#!/usr/bin/env python3
"""Collect read-only, sanitized VM measurements over strict-known-host SSH.

Credentials are read locally from .env and supplied only to SSH's terminal
prompts. The sampler never writes remote files or changes remote services.
"""

import argparse
import base64
import datetime
import errno
import json
import os
from pathlib import Path
import pty
import re
import select
import shlex
import signal
import sys
import termios
import time


def read_credentials(path):
    values = {}
    for line in path.read_text().splitlines():
        match = re.match(r"^\s*(?:export\s+)?(SSH_[A-Z_]+)\s*=\s*(.*)$", line)
        if match:
            raw = match.group(2).strip()
            if raw.startswith(("'", '"')):
                parts = shlex.split(raw, comments=True)
                values[match.group(1)] = parts[0] if parts else ""
            else:
                values[match.group(1)] = re.split(r"\s+#", raw, maxsplit=1)[0].strip()
    return values


def ssh_json(credentials, remote_source, on_record):
    host, user = credentials["SSH_HOST"], credentials["SSH_USER"]
    host_parts = shlex.split(host)
    if len(host_parts) == 2 and host_parts[0] == "ssh":
        host = host_parts[1]
    if not re.fullmatch(r"[A-Za-z0-9_.:-]+", host) or not re.fullmatch(r"[A-Za-z0-9_.-]+", user):
        raise ValueError("SSH host/user has an unsupported format")
    encoded = base64.b64encode(remote_source.encode()).decode()
    remote_command = "python3 -u -c " + shlex.quote(
        "import base64;exec(base64.b64decode(" + repr(encoded) + "))"
    )
    args = ["ssh", "-T", "-o", "StrictHostKeyChecking=yes", "-o", "LogLevel=ERROR",
            "-o", "ConnectTimeout=15", "-o", "ServerAliveInterval=15", "-o",
            "ServerAliveCountMax=2", "-l", user, host, remote_command]
    pid, fd = pty.fork()
    if pid == 0:
        attrs = termios.tcgetattr(0)
        attrs[3] &= ~termios.ECHO
        termios.tcsetattr(0, termios.TCSANOW, attrs)
        os.execvp(args[0], args)
    pending = ""
    auth_attempts = 0
    last_data = time.monotonic()
    child_reaped = False
    try:
        while True:
            ready, _, _ = select.select([fd], [], [], 1)
            if not ready:
                done, status = os.waitpid(pid, os.WNOHANG)
                if done:
                    child_reaped = True
                    return os.waitstatus_to_exitcode(status)
                if time.monotonic() - last_data > 90:
                    raise TimeoutError("SSH produced no measurement for 90 seconds")
                continue
            try:
                chunk = os.read(fd, 65536)
            except OSError as exc:
                if exc.errno == errno.EIO:
                    _, status = os.waitpid(pid, 0)
                    child_reaped = True
                    return os.waitstatus_to_exitcode(status)
                raise
            if not chunk:
                _, status = os.waitpid(pid, 0)
                child_reaped = True
                return os.waitstatus_to_exitcode(status)
            last_data = time.monotonic()
            pending += chunk.decode(errors="replace").replace("\r", "")
            prompt = pending.lower()
            if re.search(r"(?:passphrase[^\n]*|password):\s*$", prompt):
                auth_attempts += 1
                if auth_attempts > 4:
                    raise RuntimeError("SSH authentication failed after four prompts")
                key = "SSH_PASSPHARSE" if "passphrase" in prompt else "SSH_PASSWORD"
                secret = credentials.get(key, "")
                if not secret:
                    raise RuntimeError("SSH requested a credential that is absent")
                os.write(fd, secret.encode() + b"\n")
                pending = ""
            while "\n" in pending:
                line, pending = pending.split("\n", 1)
                if line.startswith("BENCH_JSON:"):
                    on_record(json.loads(line[len("BENCH_JSON:"):]))
                elif "Host key verification failed" in line:
                    raise RuntimeError("SSH host key verification failed; known-host validation preserved")
                elif "Permission denied" in line:
                    raise RuntimeError("SSH authentication rejected")
                elif line.strip():
                    safe = line
                    for secret in sorted(credentials.values(), key=len, reverse=True):
                        if secret:
                            safe = safe.replace(secret, "[redacted]")
                    safe = safe.replace(str(Path.home()), "[home]")
                    print("SSH diagnostic: " + safe[:500], file=sys.stderr)
    finally:
        if not child_reaped:
            try:
                os.kill(pid, signal.SIGTERM)
            except ProcessLookupError:
                pass
        os.close(fd)


REMOTE_COMMON = r'''
import datetime,json,os,pathlib,subprocess,time,urllib.request
def emit(record):
    record["utc"] = datetime.datetime.now(datetime.timezone.utc).isoformat()
    print("BENCH_JSON:"+json.dumps(record,separators=(",", ":")),flush=True)
def run(args, timeout=10):
    p=subprocess.run(args,capture_output=True,text=True,timeout=timeout)
    return p.returncode,p.stdout
'''

REMOTE_DISCOVERY = REMOTE_COMMON + r'''
mem={}
for line in pathlib.Path("/proc/meminfo").read_text().splitlines():
    k,v=line.split(":",1)
    if k in ("MemTotal","MemAvailable","SwapTotal","SwapFree"): mem[k+"KiB"]=int(v.split()[0])
rc,containers=run(["docker","ps","--format","{{json .}}"])
docker_access=rc==0
items=[]
if rc==0:
    for line in containers.splitlines():
        row=json.loads(line)
        items.append({k:row.get(k) for k in ("Names","Image","Status","Ports")})
rc,processes=run(["ps","-eo","comm=,pcpu=,rss=","--sort=-pcpu"])
process_rows=[]
if rc==0:
    for line in processes.splitlines()[:15]:
        fields=line.split()
        if len(fields)==3:process_rows.append(dict(name=fields[0],cpu_pct=float(fields[1]),rss_kib=int(fields[2])))
release=pathlib.Path.home()/".procharts/release"
release_data={}
if release.exists():
    for line in release.read_text().splitlines():
        if "=" in line:
            k,v=line.split("=",1)
            if k in ("SLOT","TAG","IMAGE_TAG","PORT","ACTIVE_SLOT","ACTIVE_PORT","RELEASE_SHA","PREVIOUS_TAG","ACTIVE_TAG","APP_PORT"): release_data[k]=v
rc,os_name=run(["lsb_release","-ds"])
emit(dict(kind="discovery",cpu_count=os.cpu_count(),os=os_name.strip(),memory=mem,load=os.getloadavg(),containers=items,docker_access=docker_access,processes=process_rows,release=release_data))
'''

REMOTE_SAMPLE = REMOTE_COMMON + r'''
import collections,re
INTERVAL=__INTERVAL__
DURATION=__DURATION__
prev_cpu=None
start=time.monotonic()
previous_logs=datetime.datetime.now(datetime.timezone.utc).isoformat()
index=0
while time.monotonic()-start < DURATION:
    tick=time.monotonic()
    row={"kind":"sample","index":index,"elapsed_s":round(tick-start,2),"load":os.getloadavg()}
    cpu=[int(x) for x in pathlib.Path("/proc/stat").read_text().splitlines()[0].split()[1:]]
    if prev_cpu:
        diff=[a-b for a,b in zip(cpu,prev_cpu)]
        total=sum(diff[:8])
        row["host_cpu_busy_pct"]=round(100*(total-diff[3]-diff[4])/total,2) if total else 0
        row["host_cpu_iowait_pct"]=round(100*diff[4]/total,2) if total else 0
        row["host_cpu_steal_pct"]=round(100*diff[7]/total,2) if total else 0
    prev_cpu=cpu
    mem={}
    for line in pathlib.Path("/proc/meminfo").read_text().splitlines():
        k,v=line.split(":",1)
        if k in ("MemTotal","MemAvailable","SwapTotal","SwapFree"):mem[k+"KiB"]=int(v.split()[0])
    row["memory"]=mem
    rc,stats=run(["docker","stats","--no-stream","--format","{{json .}}"],timeout=15)
    row["containers"]=[json.loads(line) for line in stats.splitlines()] if rc==0 else []
    # Keep only metric fields; IDs and arbitrary Docker labels are omitted.
    row["containers"]=[{k:c.get(k) for k in ("Name","CPUPerc","MemUsage","MemPerc","NetIO","BlockIO","PIDs")} for c in row["containers"]]
    rc,sockets=run(["ss","-Htan"])
    counts=collections.Counter()
    if rc==0:
        for line in sockets.splitlines():
            fields=line.split()
            if len(fields)>=5:
                for label,pos in (("local",3),("peer",4)):
                    port=fields[pos].rsplit(":",1)[-1]
                    if port in ("3000","3001","3002","8080","8090","5432","6543","6379"):
                        counts[label+":"+port+":"+fields[0]]+=1
    row["tcp_connections"]=dict(counts)
    if index%3==0:
        sql="SELECT row_to_json(x) FROM (SELECT sum(numbackends) AS connections,sum(xact_commit) AS xact_commit,sum(xact_rollback) AS xact_rollback,sum(blks_read) AS blks_read,sum(blks_hit) AS blks_hit,sum(tup_returned) AS tup_returned,sum(tup_fetched) AS tup_fetched,sum(tup_inserted) AS tup_inserted,sum(tup_updated) AS tup_updated,sum(temp_bytes) AS temp_bytes,sum(deadlocks) AS deadlocks FROM pg_stat_database) x"
        rc,result=run(["docker","exec","-u","postgres","supabase-db","psql","-XAt","-U","postgres","-d","postgres","-c",sql])
        row["postgres_stats_available"]=rc==0
        if rc==0:
            try:row["postgres"]=json.loads(result.strip())
            except ValueError:pass
        sql="SELECT json_agg(x) FROM (SELECT COALESCE(state,'internal') AS state,COALESCE(wait_event_type,'none') AS wait_type,count(*) AS count FROM pg_stat_activity GROUP BY state,wait_event_type) x"
        rc,result=run(["docker","exec","-u","postgres","supabase-db","psql","-XAt","-U","postgres","-d","postgres","-c",sql])
        if rc==0:
            try:row["postgres_activity"]=json.loads(result.strip())
            except ValueError:pass
        log_end=datetime.datetime.now(datetime.timezone.utc).isoformat()
        logs={}
        for name in ("procharts-app-blue","procharts-app-green","market-data-market-data-1","scanner-scanner-1"):
            p=subprocess.run(["docker","logs","--since",previous_logs,"--until",log_end,"--tail","1500",name],capture_output=True,text=True,timeout=10)
            if p.returncode:continue
            lines=(p.stdout+"\n"+p.stderr).splitlines()
            counters=collections.Counter()
            statuses=collections.Counter()
            kinds=collections.Counter()
            for line in lines:
                low=line.lower()
                for key,pattern in (("timeout",r"timed? ?out|timeout|deadline exceeded"),("rate_limit",r"rate.?limit|too many requests|\b429\b"),("error",r"error|exception|fatal|panic"),("warning",r"warn"),("provider",r"alpaca|yahoo|binance"),("cache",r"cache")):
                    if re.search(pattern,low):counters[key]+=1
                for status in re.findall(r'(?:"status"\s*:\s*|status=|HTTP/1\.[01]"\s+)([1-5][0-9][0-9])',line):statuses[status]+=1
                if line.strip():counters["lines"]+=1
                try:
                    obj=json.loads(line)
                    for key in ("level","event","type"):
                        val=obj.get(key)
                        if isinstance(val,str) and re.fullmatch(r"[A-Za-z0-9_.:-]{1,70}",val):kinds[key+":"+val]+=1
                except ValueError:pass
            logs[name]={"counts":dict(counters),"http_statuses":dict(statuses),"event_kinds":dict(kinds),"truncated_possible":len(lines)>=1500}
        row["logs_since_utc"]=previous_logs
        row["logs_until_utc"]=log_end
        row["log_summary"]=logs
        previous_logs=log_end
    row["collection_ms"]=round((time.monotonic()-tick)*1000)
    emit(row)
    index+=1
    time.sleep(max(0,INTERVAL-(time.monotonic()-tick)))
emit({"kind":"complete","samples":index,"elapsed_s":round(time.monotonic()-start,2)})
'''

REMOTE_DETAILS = REMOTE_COMMON + r'''
rc,names=run(["docker","ps","--format","{{.Names}}"])
details=[]
for name in names.splitlines():
    rc,result=run(["docker","inspect",name])
    if rc:continue
    c=json.loads(result)[0]
    cfg=c["HostConfig"]
    entry={"name":name,"memory_limit_bytes":cfg.get("Memory"),"nano_cpus":cfg.get("NanoCpus"),"cpu_quota":cfg.get("CpuQuota"),"restart_count":c.get("RestartCount"),"started_at":c["State"].get("StartedAt"),"health":c["State"].get("Health",{}).get("Status")}
    if name.startswith("procharts-app"):
        env=dict(x.split("=",1) for x in c["Config"].get("Env",[]) if "=" in x)
        entry["feature_configuration"]={key+"_configured":bool(env.get(key)) for key in ("REDIS_URL","MARKET_DATA_URL","SCANNER_URL")}
    details.append(entry)
health=[]
for service,url in (("app","http://127.0.0.1:3000/api/health"),("app_ready","http://127.0.0.1:3000/api/ready"),("market_data","http://127.0.0.1:8080/health"),("scanner","http://127.0.0.1:8090/health")):
    start=time.monotonic()
    try:
        with urllib.request.urlopen(url,timeout=10) as resp:
            data=json.loads(resp.read())
            selected={k:v for k,v in data.items() if k in ("ok","status","version","release","commit","sha","db","algoVersion","intervals")}
            health.append({"service":service,"http_status":resp.status,"duration_ms":round((time.monotonic()-start)*1000,1),"body":selected})
    except Exception as exc:
        health.append({"service":service,"error_type":type(exc).__name__})
sql="SELECT json_agg(x) FROM (SELECT datname,stats_reset,numbackends,temp_files,temp_bytes,deadlocks FROM pg_stat_database WHERE datname IN ('postgres','_supabase')) x"
rc,result=run(["docker","exec","-u","postgres","supabase-db","psql","-XAt","-U","postgres","-d","postgres","-c",sql])
database=json.loads(result.strip()) if rc==0 else None
sql="SELECT json_agg(extname) FROM pg_extension WHERE extname IN ('pg_stat_statements','pg_net','pg_cron')"
rc,result=run(["docker","exec","-u","postgres","supabase-db","psql","-XAt","-U","postgres","-d","postgres","-c",sql])
extensions=json.loads(result.strip()) if rc==0 else None
emit({"kind":"details","containers":details,"health":health,"database":database,"database_extensions":extensions})
'''

REMOTE_QUERY_STATS = REMOTE_COMMON + r'''
import re
# Read only aggregated statement statistics. Never emit SQL or literal values.
sql="SELECT json_agg(x) FROM (SELECT queryid::text,query,calls,total_exec_time,mean_exec_time,max_exec_time,rows,shared_blks_hit,shared_blks_read,temp_blks_read,temp_blks_written FROM extensions.pg_stat_statements WHERE dbid=(SELECT oid FROM pg_database WHERE datname=current_database()) ORDER BY total_exec_time DESC LIMIT 120) x"
rc,result=run(["docker","exec","-u","postgres","supabase-db","psql","-XAt","-U","postgres","-d","postgres","-c",sql])
rows=[]
if rc==0:
    for item in json.loads(result.strip()) or []:
        query=item.pop("query")
        first=re.match(r"\s*(\w+)",query)
        item["operation"]=first.group(1).upper() if first else "unknown"
        relations=re.findall(r'\b(?:FROM|JOIN|UPDATE|INTO)\s+([A-Za-z_][A-Za-z0-9_.]*)',query,re.I)
        item["relations"]=sorted(set(relations))[:12]
        rows.append(item)
emit({"kind":"query_stats","available":rc==0,"limit":120,"statements":rows})
'''

REMOTE_LOG_AUDIT = REMOTE_COMMON + r'''
import collections,re
results={}
for name in ("procharts-app-blue","procharts-app-green","market-data-market-data-1","scanner-scanner-1"):
    p=subprocess.run(["docker","logs","--timestamps","--since",__SINCE__,"--until",__UNTIL__,"--tail","20000",name],capture_output=True,text=True,timeout=20)
    if p.returncode:continue
    lines=(p.stdout+"\n"+p.stderr).splitlines()
    counts=collections.Counter()
    events=[]
    for line in lines:
        low=line.lower()
        tags=[]
        for key,pattern in (("timeout",r"timed? ?out|timeout|deadline exceeded"),("rate_limit",r"rate.?limit|too many requests|\b429\b"),("error",r"error|exception|fatal|panic"),("upstream_fetch_failed",r"upstream fetch failed")):
            if re.search(pattern,low):counts[key]+=1;tags.append(key)
        if line.strip():counts["lines"]+=1
        if tags:
            match=re.search(r"upstream fetch failed(?:\s|:)+([A-Z][A-Z0-9.^-]{0,15})\b",line)
            events.append({"utc":line.split()[0],"categories":tags,"symbol":match.group(1) if match else None,"intervals":re.findall(r"\b(?:1m|5m|15m|30m|1h|4h|1d|1w|1M)\b",line),"explicit_timeout_reason":"aborted due to timeout" in low})
    results[name]={"counts":dict(counts),"events":events[-50:],"event_limit":50,"log_tail_limit":20000,"truncated_possible":len(lines)>=20000}
emit({"kind":"log_audit","window_start":__SINCE__,"window_end":__UNTIL__,"containers":results})
'''


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--env-file", type=Path, default=Path(".env"))
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--mode", choices=["discover", "details", "query-stats", "logs", "sample"], default="discover")
    parser.add_argument("--interval", type=int, default=10)
    parser.add_argument("--duration", type=int, default=2400)
    parser.add_argument("--since", help="UTC start for a bounded post-run log audit")
    parser.add_argument("--until", help="UTC end for a bounded post-run log audit")
    args = parser.parse_args()
    credentials = read_credentials(args.env_file)
    if not 5 <= args.interval <= 60 or not 10 <= args.duration <= 7200:
        parser.error("interval must be 5–60 seconds; duration must be 10–7200 seconds")
    if args.mode == "logs":
        try:
            begin = datetime.datetime.fromisoformat(args.since.replace("Z", "+00:00"))
            end = datetime.datetime.fromisoformat(args.until.replace("Z", "+00:00"))
            if begin.tzinfo is None or end.tzinfo is None or not 0 < (end - begin).total_seconds() <= 7200:
                raise ValueError("invalid window")
        except (AttributeError, ValueError):
            parser.error("logs mode requires --since/--until timezone-aware timestamps spanning at most two hours")
    source = {"discover": REMOTE_DISCOVERY, "details": REMOTE_DETAILS, "query-stats": REMOTE_QUERY_STATS, "logs": REMOTE_LOG_AUDIT, "sample": REMOTE_SAMPLE}[args.mode].replace("__INTERVAL__", str(args.interval)).replace("__DURATION__", str(args.duration)).replace("__SINCE__", repr(args.since)).replace("__UNTIL__", repr(args.until))
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with args.output.open("a") as out:
        def record(row):
            out.write(json.dumps(row) + "\n")
            out.flush()
            if args.mode == "query-stats":
                print(json.dumps({"utc": row["utc"], "available": row["available"], "statements": len(row["statements"])}), flush=True)
            elif args.mode != "sample" or row.get("kind") == "complete":
                print(json.dumps(row), flush=True)
            elif row.get("index", 0) % 6 == 0:
                print(json.dumps({k:row.get(k) for k in ("utc", "index", "host_cpu_busy_pct", "load", "collection_ms")}), flush=True)
        status = ssh_json(credentials, source, record)
    if status:
        raise SystemExit("SSH exited unsuccessfully (details suppressed to protect credentials)")


if __name__ == "__main__":
    main()
