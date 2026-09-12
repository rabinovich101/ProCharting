#!/usr/bin/env python3
"""Summarize saved server measurements and correlate browser suite UTC windows."""

import argparse
import collections
import datetime
import json
import math
from pathlib import Path
import re
import statistics


def read_jsonl(path):
    if not path.exists():
        return []
    return [json.loads(line) for line in path.read_text().splitlines() if line.strip()]


def timestamp(value):
    return datetime.datetime.fromisoformat(value.replace("Z", "+00:00")).timestamp()


def numeric_summary(values):
    values = sorted(value for value in values if value is not None)
    if not values:
        return None
    return {
        "count": len(values),
        "min": round(values[0], 3),
        "median": round(statistics.median(values), 3),
        "p95": round(values[max(0, math.ceil(len(values) * 0.95) - 1)], 3),
        "max": round(values[-1], 3),
    }


def memory_mib(value):
    match = re.match(r"([\d.]+)\s*([A-Za-z]+)", value or "")
    if not match:
        return None
    scales = {"B": 1 / 1048576, "KiB": 1 / 1024, "MiB": 1, "GiB": 1024,
              "kB": 1000 / 1048576, "MB": 1000000 / 1048576, "GB": 1000000000 / 1048576}
    return float(match.group(1)) * scales[match.group(2)]


def summarize(rows):
    if not rows:
        return {"sample_count": 0}
    summary = {
        "start_utc": rows[0]["utc"],
        "end_utc": rows[-1]["utc"],
        "sample_count": len(rows),
        "host_cpu_busy_pct": numeric_summary([r.get("host_cpu_busy_pct") for r in rows]),
        "host_cpu_iowait_pct": numeric_summary([r.get("host_cpu_iowait_pct") for r in rows]),
        "host_cpu_steal_pct": numeric_summary([r.get("host_cpu_steal_pct") for r in rows]),
        "available_memory_mib": numeric_summary([r["memory"]["MemAvailableKiB"] / 1024 for r in rows]),
        "swap_used_mib": numeric_summary([(r["memory"]["SwapTotalKiB"] - r["memory"]["SwapFreeKiB"]) / 1024 for r in rows]),
        "load_1m": numeric_summary([r["load"][0] for r in rows]),
        "collection_ms": numeric_summary([r["collection_ms"] for r in rows]),
    }
    socket_keys = {key for row in rows for key in row.get("tcp_connections", {})}
    summary["host_tcp_connection_max"] = {
        key: max(row.get("tcp_connections", {}).get(key, 0) for row in rows)
        for key in sorted(socket_keys)
    }
    names = sorted({c["Name"] for row in rows for c in row["containers"]})
    summary["containers"] = {}
    for name in names:
        samples = [c for row in rows for c in row["containers"] if c["Name"] == name]
        memory = [memory_mib(c["MemUsage"]) for c in samples]
        summary["containers"][name] = {
            "cpu_pct_one_core": numeric_summary([float(c["CPUPerc"].rstrip("%")) for c in samples]),
            "memory_mib": numeric_summary(memory),
            "memory_first_mib": round(memory[0], 3),
            "memory_last_mib": round(memory[-1], 3),
        }
    pg_rows = [row for row in rows if "postgres" in row]
    if len(pg_rows) >= 2:
        first, last = pg_rows[0], pg_rows[-1]
        summary["postgres_counter_window"] = {"start_utc": first["utc"], "end_utc": last["utc"]}
        summary["postgres_deltas"] = {k: last["postgres"][k] - first["postgres"][k]
                                      for k in first["postgres"] if k != "connections"}
        summary["postgres_counter_reset_detected"] = any(v < 0 for v in summary["postgres_deltas"].values())
        summary["postgres_connections"] = numeric_summary([row["postgres"]["connections"] for row in pg_rows])
        deltas = summary["postgres_deltas"]
        total = deltas["blks_hit"] + deltas["blks_read"]
        summary["postgres_buffer_hit_pct"] = round(deltas["blks_hit"] / total * 100, 3) if total > 0 and not summary["postgres_counter_reset_detected"] else None
    log_counts = collections.defaultdict(collections.Counter)
    log_statuses = collections.defaultdict(collections.Counter)
    for row in rows:
        for name, entry in row.get("log_summary", {}).items():
            log_counts[name].update(entry["counts"])
            log_statuses[name].update(entry["http_statuses"])
    summary["log_counts"] = {name: dict(counts) for name, counts in log_counts.items()}
    summary["log_http_statuses"] = {name: dict(counts) for name, counts in log_statuses.items()}
    return summary


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    parser.add_argument("--browser-file", action="append", type=Path,
                        help="Authoritative browser JSONL; repeat for multiple files. Defaults to browser-candles.jsonl.")
    parser.add_argument("--isolated-browser-file", action="append", type=Path, default=[],
                        help="Keep this browser run separate using its filename in the suite label.")
    args = parser.parse_args()
    server = [r for r in read_jsonl(args.directory / "server-samples.jsonl") if r["kind"] == "sample"]
    isolated_paths = [args.directory / p for p in args.isolated_browser_file]
    browser_paths = [args.directory / p for p in (args.browser_file or [Path("browser-candles.jsonl")])] + isolated_paths
    browser = [{**r, "_isolated_source": path.stem if path in isolated_paths else None}
               for path in browser_paths for r in read_jsonl(path) if r["type"] == "sample"]
    result = {"generated_utc": datetime.datetime.now(datetime.timezone.utc).isoformat(),
              "method": "Server sample-emission timestamps falling within each browser suite window; p95 uses nearest rank. A suite combines its recorded scenarios. Per-pane browser windows are too short for reliable server percentiles.",
              "browser_sources": [str(p.name) for p in browser_paths],
              "overall_scope": "All observed server samples, including tooling pilots and other shared-host work; authoritative browser suite windows are reported separately.",
              "overall": summarize(server), "browser_suites": {}}
    if browser:
        earliest = min(timestamp(r["start"]) for r in browser)
        result["before_browser_scenarios"] = summarize([r for r in server if timestamp(r["utc"]) < earliest])
    grouped = collections.defaultdict(list)
    for row in browser:
        grouped[(row["venue"], row["suite"], row["_isolated_source"])].append(row)
    for (venue, suite, source), rows in grouped.items():
        start = min(timestamp(r["start"]) for r in rows)
        end = max(timestamp(r["end"]) for r in rows)
        matches = [r for r in server if start <= timestamp(r["utc"]) <= end]
        result["browser_suites"][venue + ":" + suite + ("@" + source if source else "")] = {
            "browser_start_utc": min(r["start"] for r in rows),
            "browser_end_utc": max(r["end"] for r in rows),
            "browser_scenario_count": len(rows), "server": summarize(matches),
        }
    result["api_suites"] = {}
    for venue in ("stocks", "crypto"):
        path = args.directory / ("api-" + venue + ".json")
        if not path.exists():
            continue
        api = json.loads(path.read_text())
        start, end = timestamp(api["startedAt"]), timestamp(api["completedAt"])
        result["api_suites"][venue] = {
            "api_start_utc": api["startedAt"], "api_end_utc": api["completedAt"],
            "completed_requests": api["summary"]["completedRequests"],
            "http_statuses": dict(collections.Counter(str(r.get("status")) for r in api["requests"])),
            "server": summarize([r for r in server if start <= timestamp(r["utc"]) <= end]),
        }
    snapshots = read_jsonl(args.directory / "server-query-stats.jsonl")
    if len(snapshots) >= 2 and snapshots[0]["available"] and snapshots[-1]["available"]:
        first, last = snapshots[0], snapshots[-1]
        by_id = {row["queryid"]: row for row in first["statements"]}
        deltas = []
        for row in last["statements"]:
            old = by_id.get(row["queryid"])
            if not old:
                continue
            calls = row["calls"] - old["calls"]
            elapsed = row["total_exec_time"] - old["total_exec_time"]
            if calls <= 0 or elapsed < 0:
                continue
            deltas.append({"queryid": row["queryid"], "operation": row["operation"],
                           "relations": row["relations"], "calls": calls,
                           "execution_ms": round(elapsed, 3), "mean_ms": round(elapsed / calls, 3),
                           "rows": row["rows"] - old["rows"],
                           "rows_per_call": round((row["rows"] - old["rows"]) / calls, 3),
                           "shared_blks_read": row["shared_blks_read"] - old["shared_blks_read"],
                           "temp_bytes_written": (row["temp_blks_written"] - old["temp_blks_written"]) * 8192})
        result["query_stats_window"] = {"start_utc": first["utc"], "end_utc": last["utc"],
                                        "limit_per_snapshot": 120,
                                        "deltas": sorted(deltas, key=lambda r: r["execution_ms"], reverse=True)}
    output = args.directory / "server-summary.json"
    output.write_text(json.dumps(result, indent=2) + "\n")
    print(str(output))


if __name__ == "__main__":
    main()
