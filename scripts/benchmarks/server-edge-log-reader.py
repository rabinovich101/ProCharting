#!/usr/bin/env python3
"""Read bounded Caddy access logs through SSH; emit only sanitized metrics.

Uses the provided SSH password for a read-only sudo command as the caddy user.
Client addresses are HMAC-pseudonymized with a random key discarded after each
snapshot. No addresses, queries, cookies, authorization headers or SQL are saved.
"""

import argparse
import datetime
import json
from pathlib import Path
import runpy


READER = r'''
import collections,datetime,hashlib,hmac,json,math,os,pathlib,urllib.parse
options=__OPTIONS__
salt=os.urandom(32)
path=pathlib.Path('/var/log/caddy/procharts.log')
limit=16*1024*1024
with path.open('rb') as f:
    size=path.stat().st_size
    f.seek(max(0,size-limit))
    data=f.read()
    if size>limit:data=data.split(b'\n',1)[-1]
records=[]
bad=0
for line in data.splitlines():
    try:r=json.loads(line)
    except ValueError:bad+=1;continue
    ts=r.get('ts',0)
    if not options['since']<=ts<=options['until']:continue
    req=r.get('request',{})
    uri=urllib.parse.urlsplit(req.get('uri','')).path
    route=uri if uri in options['allowed_paths'] else '/api/other' if uri.startswith('/api/') else '/assets' if uri.startswith('/_next/') else '/other'
    headers={k.lower():v for k,v in req.get('headers',{}).items()}
    header=options['trusted_header'].lower()
    value=headers.get(header) if header else None
    if isinstance(value,list):value=value[0] if value else None
    address=str(value or 'unknown')
    client='anon-'+hmac.new(salt,address.encode(),hashlib.sha256).hexdigest()[:12]
    duration=r.get('duration')
    timing=isinstance(duration,(int,float))
    usable_start=timing and not (route=='/api/stocks/stream' and r.get('status')==200 and duration==0)
    records.append({'utc':datetime.datetime.fromtimestamp(ts,datetime.timezone.utc).isoformat(),'epoch':ts,'request_start_epoch':ts-duration if usable_start else None,'route':route,'status':r.get('status'),'duration_ms':round(duration*1000,3) if timing else None,'duration_available':timing,'logger':r.get('logger'),'bytes':r.get('size',0),'client':client,'client_address_known':address!='unknown'})
def summarize(rows):
    groups=collections.defaultdict(list)
    for r in rows:groups[r['route']].append(r)
    result={}
    for route,items in groups.items():
        durations=sorted(r['duration_ms'] for r in items if r['duration_ms'] is not None);n=len(durations)
        result[route]={'count':len(items),'duration_sample_count':n,'duration_ms_p50':durations[max(0,math.ceil(n*.5)-1)] if n else None,'duration_ms_p95':durations[max(0,math.ceil(n*.95)-1)] if n else None,'duration_ms_max':durations[-1] if n else None,'statuses':dict(collections.Counter(str(r['status']) for r in items)),'clients':dict(collections.Counter(r['client'] for r in items)),'duration_semantics':'completed stream lifetime' if route=='/api/stocks/stream' else 'edge request duration'}
    return result
errors=[r for r in records if isinstance(r['status'],int) and r['status']>=400]
streams=[r for r in records if r['route']=='/api/stocks/stream']
error_seconds=collections.Counter((r['utc'][:19]+'Z',r['route'],r['status'],r['client']) for r in errors)
failures=[]
for r in streams:
    if r['status']!=429:continue
    matches=[x for x in streams if x['client']==r['client'] and x['status']==200 and x['request_start_epoch'] is not None]
    active=[x for x in matches if x['request_start_epoch']<=r['epoch']<x['epoch']]
    opened=[x for x in matches if r['epoch']-60<x['request_start_epoch']<=r['epoch']]
    failures.append({'utc':r['utc'],'client':r['client'],'completed_log_active_stream_lower_bound':len(active),'completed_log_accepted_opens_previous_60s_lower_bound':len(opened)})
result={'kind':'edge_log_audit','since_utc':datetime.datetime.fromtimestamp(options['since'],datetime.timezone.utc).isoformat(),'until_utc':datetime.datetime.fromtimestamp(options['until'],datetime.timezone.utc).isoformat(),'trusted_client_header':options['trusted_header'],'client_pseudonym_scope':'random HMAC key per snapshot; compare client labels only within this record','groups':summarize(records),'windows':{},'http_error_seconds':[{'utc_second':k[0],'route':k[1],'status':k[2],'client':k[3],'count':v} for k,v in sorted(error_seconds.items())],'stream_requests':streams,'stream_429_context':failures,'bounded_bytes':len(data),'parse_errors':bad,'truncated_older_bytes':max(0,size-limit)}
for w in options['windows']:
    result['windows'][w['label']]={'start':w['start'],'end':w['end'],'groups':summarize([r for r in records if w['start']<=r['epoch']<=w['end']])}
print(json.dumps(result))
'''


def epoch(value):
    parsed = datetime.datetime.fromisoformat(value.replace('Z', '+00:00'))
    if parsed.tzinfo is None:
        raise ValueError('Timezone required')
    return parsed.timestamp()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--env-file', type=Path, default=Path('.env'))
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--since', required=True)
    parser.add_argument('--until', required=True)
    parser.add_argument('--browser-file', action='append', type=Path, default=[])
    args = parser.parse_args()
    since, until = epoch(args.since), epoch(args.until)
    if not 0 < until - since <= 7200:
        parser.error('Read window must span at most two hours')
    windows = {}
    for path in args.browser_file:
        for line in path.read_text().splitlines():
            row = json.loads(line)
            if row.get('type') != 'sample':
                continue
            label = row['venue'] + ':' + row['suite']
            start, end = epoch(row['start']), epoch(row['end'])
            if label not in windows:
                windows[label] = {'label': label, 'start': start, 'end': end}
            else:
                windows[label]['start'] = min(windows[label]['start'], start)
                windows[label]['end'] = max(windows[label]['end'], end)
    if windows:
        windows['authoritative-all'] = {'label': 'authoritative-all', 'start': min(w['start'] for w in windows.values()), 'end': until}
    api = Path('app/procharts/app/api')
    allowed = []
    for route in api.rglob('route.ts'):
        parts = route.parent.relative_to(api).parts
        if all('[' not in part and '(' not in part for part in parts):
            allowed.append('/api/' + '/'.join(parts))
    options = {'since': since, 'until': until, 'allowed_paths': allowed, 'windows': list(windows.values())}
    helper = runpy.run_path(str(Path(__file__).with_name('server-monitor.py')))
    source = helper['REMOTE_COMMON'] + '\nimport sys\n'
    source += "rc,names=run(['docker','ps','--format','{{.Names}}'])\nheader=''\n"
    source += "for name in names.splitlines():\n    if name.startswith('procharts-app'):\n        rc,result=run(['docker','inspect',name])\n        if rc==0:\n            env=dict(x.split('=',1) for x in json.loads(result)[0]['Config'].get('Env',[]) if '=' in x)\n            header=env.get('BACKTESTER_TRUSTED_CLIENT_IP_HEADER','')\n            break\n"
    source += 'options=' + repr(options) + "\noptions['trusted_header']=header\n"
    source += 'reader=' + repr(READER) + "\nreader=reader.replace('__OPTIONS__',repr(options))\n"
    source += "sys.stdout.write('password:');sys.stdout.flush()\ncredential=sys.stdin.readline().rstrip(chr(10))\n"
    source += "p=subprocess.run(['sudo','-S','-p','','-u','caddy','python3','-c',reader],input=credential+chr(10),capture_output=True,text=True,timeout=30)\n"
    source += "record=json.loads(p.stdout) if p.returncode==0 else {'kind':'edge_log_audit','available':False}\nemit(record)\n"
    args.output.parent.mkdir(parents=True, exist_ok=True)

    def save(record):
        with args.output.open('a') as out:
            out.write(json.dumps(record) + '\n')
        print(json.dumps({'utc': record['utc'], 'kind': record['kind'], 'routes': len(record.get('groups', {})), 'http_error_seconds': len(record.get('http_error_seconds', [])), 'stream_429_count': len(record.get('stream_429_context', []))}))

    status = helper['ssh_json'](helper['read_credentials'](args.env_file), source, save)
    if status:
        raise SystemExit(status)


if __name__ == '__main__':
    main()
