#!/usr/bin/env python3
"""Compare production daily OHLCV against Yahoo using only the Python standard library.

Example live capture:
    python3 reproduce_daily_audit.py --output-dir /tmp/daily-audit-live

Example replay without network requests:
    python3 reproduce_daily_audit.py --output-dir /tmp/daily-audit-replay \
        --replay /tmp/daily-audit-live/raw --as-of 2026-09-06

Session dates use America/New_York. The --as-of date defaults to today's New
York date and is ALWAYS excluded, even after the market closes. This deliberately
audits completed prior sessions only. Yahoo's live range=1y is relative to fetch
time; use saved captures and an explicit --as-of date for historical replay.

Thresholds are reported separately: strict absolute difference > $0.01,
absolute difference > $0.01005 to tolerate small floating-point artifacts,
and an absolute difference greater than one cent after rounding each source's
price to cents (Decimal ROUND_HALF_UP). Yahoo quote OHLC is used, not adjclose.

Output must be outside the directory containing this script. Saved raw captures
are read-only in replay mode. Price differences are findings, not execution
errors. Fetch/schema/row-validation errors, duplicate dates, and missing sessions
inside the common source span produce a nonzero exit after available evidence
has been written. Missing sessions are relative to the other source; this is
not an independent exchange-calendar audit.
"""

import argparse
import concurrent.futures
import csv
import datetime as dt
from decimal import Decimal, ROUND_HALF_UP
import json
import math
from pathlib import Path
import sys
import time
import urllib.request
from zoneinfo import ZoneInfo


SYMBOLS = (
    "AAPL MSFT NVDA AMZN GOOGL META TSLA AVGO JPM V MA UNH XOM WMT COST HD "
    "PG JNJ ABBV BAC KO PEP MRK CVX CRM ORCL NFLX AMD QCOM INTC CSCO ADBE "
    "DIS NKE MCD ABT TMO ACN GE CAT GS MS WFC SPY QQQ IWM"
).split()
FIELDS = ("open", "high", "low", "close", "volume")
PRICE_FIELDS = FIELDS[:4]
NY = ZoneInfo("America/New_York")
STRICT_THRESHOLD = 0.01
EPSILON_THRESHOLD = 0.01005


def write_json(path, value):
    path.write_text(json.dumps(value, indent=2, allow_nan=False) + "\n")


def finite_number(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def cents(value):
    return int(Decimal(str(value)).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP) * 100)


def span(dates):
    dates = sorted(dates)
    return {
        "rows": len(dates),
        "first": dates[0] if dates else None,
        "last": dates[-1] if dates else None,
    }


def read_or_fetch(symbol, source, args):
    filename = f"{symbol}-{source}.json"
    if args.replay:
        return json.loads((args.replay / filename).read_text())

    urls = {
        "production": (
            "https://procharts.thefiscalwire.com/api/stocks"
            f"?symbol={symbol}&interval=1d&limit=1000"
        ),
        "yahoo": (
            "https://query1.finance.yahoo.com/v8/finance/chart/"
            f"{symbol}?interval=1d&range=1y"
        ),
    }
    failures = []
    for attempt in range(3):
        try:
            requested_at = dt.datetime.now(dt.timezone.utc).isoformat()
            request = urllib.request.Request(urls[source], headers={"User-Agent": "Mozilla/5.0"})
            with urllib.request.urlopen(request, timeout=40) as response:
                raw = response.read()
                metadata = {
                    "requested_url": urls[source],
                    "retrieved_at_utc": requested_at,
                    "status": response.status,
                    "headers": {
                        key: value for key, value in response.headers.items()
                        if key.lower() in {
                            "date", "content-type", "cache-control", "etag",
                            "last-modified", "x-candle-age-ms", "x-candle-cache",
                            "cf-cache-status",
                        }
                    },
                }
            raw_path = args.output_dir / "raw" / filename
            raw_path.write_bytes(raw)
            write_json(raw_path.with_suffix(".meta.json"), metadata)
            return json.loads(raw)
        except (OSError, ValueError) as error:
            failures.append(f"attempt {attempt + 1}: {type(error).__name__}: {error}")
            if attempt < 2:
                time.sleep(1.5 * (attempt + 1))
    raise RuntimeError("; ".join(failures))


def yahoo_rows(payload):
    chart = payload["chart"]
    if chart.get("error"):
        raise ValueError(f"Yahoo API error: {chart['error']}")
    result = chart["result"][0]
    timestamps = result["timestamp"]
    quote = result["indicators"]["quote"][0]
    if not isinstance(timestamps, list):
        raise ValueError("Yahoo timestamp must be an array")
    for field in FIELDS:
        if not isinstance(quote[field], list) or len(quote[field]) != len(timestamps):
            raise ValueError(f"Yahoo {field} array length does not match timestamps")
    return [[timestamp] + [quote[field][i] for field in FIELDS]
            for i, timestamp in enumerate(timestamps)]


def index_rows(rows, milliseconds, as_of):
    if not isinstance(rows, list):
        raise ValueError("Candle response must be an array")
    valid = {}
    seen = set()
    quality = {
        "raw_rows": len(rows),
        "duplicates": [],
        "null_fields": [],
        "invalid_rows": [],
        "excluded_on_or_after_as_of": [],
    }
    for row_number, row in enumerate(rows, start=1):
        if not isinstance(row, list) or len(row) != 6:
            quality["invalid_rows"].append({"row": row_number, "reason": "Expected timestamp + OHLCV"})
            continue
        if not finite_number(row[0]):
            quality["invalid_rows"].append({"row": row_number, "reason": "Non-finite or null timestamp"})
            continue
        try:
            date = dt.datetime.fromtimestamp(row[0] / (1000 if milliseconds else 1), NY).date().isoformat()
        except (ValueError, OverflowError, OSError):
            quality["invalid_rows"].append({"row": row_number, "reason": "Invalid timestamp"})
            continue
        if date >= as_of:
            quality["excluded_on_or_after_as_of"].append(date)
            continue
        if date in seen:
            quality["duplicates"].append(date)
            valid.pop(date, None)
            continue
        seen.add(date)
        values = dict(zip(FIELDS, row[1:]))
        null_fields = [field for field, value in values.items() if value is None]
        if null_fields:
            quality["null_fields"].append({"date": date, "fields": null_fields})
            continue
        if not all(finite_number(value) for value in values.values()):
            quality["invalid_rows"].append({"date": date, "reason": "Non-finite or nonnumeric OHLCV"})
            continue
        if not (
            values["low"] <= values["open"] <= values["high"]
            and values["low"] <= values["close"] <= values["high"]
        ):
            quality["invalid_rows"].append({"date": date, "reason": "Invalid OHLC envelope"})
            continue
        if values["volume"] < 0:
            quality["invalid_rows"].append({"date": date, "reason": "Negative volume"})
            continue
        valid[date] = values
    quality["observed_session_span"] = span(seen)
    quality["valid_session_span"] = span(valid)
    return valid, seen, quality


def compare_symbol(symbol, args):
    result = {"symbol": symbol, "errors": [], "discrepancies": []}
    try:
        production_payload = read_or_fetch(symbol, "production", args)
        yahoo_payload = read_or_fetch(symbol, "yahoo", args)
        production, production_seen, pq = index_rows(production_payload, True, args.as_of)
        yahoo, yahoo_seen, yq = index_rows(yahoo_rows(yahoo_payload), False, args.as_of)
        result["production"] = pq
        result["yahoo"] = yq
        for source, quality in (("production", pq), ("yahoo", yq)):
            for issue in ("duplicates", "null_fields", "invalid_rows"):
                if quality[issue]:
                    result["errors"].append(f"{source}: {len(quality[issue])} {issue}")
        if not production_seen or not yahoo_seen:
            raise ValueError("A source has no sessions before the as-of cutoff")
        common_first = max(min(production_seen), min(yahoo_seen))
        common_last = min(max(production_seen), max(yahoo_seen))
        result["missing_production_sessions"] = sorted(yahoo_seen - production_seen)
        result["missing_yahoo_sessions_within_yahoo_span"] = sorted(
            date for date in production_seen - yahoo_seen
            if min(yahoo_seen) <= date <= max(yahoo_seen)
        )
        missing_common = sorted(
            date for date in production_seen ^ yahoo_seen
            if common_first <= date <= common_last
        )
        if missing_common:
            result["errors"].append(f"{len(missing_common)} missing sessions inside common source span")
        matched = sorted(production.keys() & yahoo.keys())
        result["matched"] = span(matched)
        if not matched:
            raise ValueError("No valid matching sessions")
        counts = {f"{field}_over_epsilon_cent": 0 for field in PRICE_FIELDS}
        counts.update({
            "high_or_low_over_strict_cent": 0,
            "high_or_low_over_epsilon_cent": 0,
            "high_or_low_over_rounded_cent": 0,
            "any_ohlc_over_strict_cent": 0,
            "any_ohlc_over_epsilon_cent": 0,
            "any_ohlc_over_rounded_cent": 0,
            "volume_unequal": 0,
            "volume_under_95pct_yahoo": 0,
        })
        for date in matched:
            pb, yb = production[date], yahoo[date]
            delta = {field: pb[field] - yb[field] for field in FIELDS}
            rounded_delta = {field: cents(pb[field]) - cents(yb[field]) for field in PRICE_FIELDS}
            flags = {}
            for label, fields in (("high_or_low", ("high", "low")), ("any_ohlc", PRICE_FIELDS)):
                flags[f"{label}_over_strict_cent"] = any(abs(delta[field]) > STRICT_THRESHOLD for field in fields)
                flags[f"{label}_over_epsilon_cent"] = any(abs(delta[field]) > EPSILON_THRESHOLD for field in fields)
                flags[f"{label}_over_rounded_cent"] = any(abs(rounded_delta[field]) > 1 for field in fields)
            for key, flag in flags.items():
                counts[key] += int(flag)
            for field in PRICE_FIELDS:
                counts[f"{field}_over_epsilon_cent"] += int(abs(delta[field]) > EPSILON_THRESHOLD)
            ratio = pb["volume"] / yb["volume"] if yb["volume"] else None
            counts["volume_unequal"] += int(delta["volume"] != 0)
            counts["volume_under_95pct_yahoo"] += int(ratio is not None and ratio < 0.95)
            if any(flags.values()):
                result["discrepancies"].append({
                    "symbol": symbol,
                    "date": date,
                    "production": pb,
                    "yahoo": yb,
                    "delta_production_minus_yahoo": delta,
                    "rounded_cents_delta": rounded_delta,
                    "volume_ratio_production_to_yahoo": ratio,
                    **flags,
                })
        result["counts"] = counts
    except Exception as error:
        result["errors"].append(f"{type(error).__name__}: {error}")
    count = result.get("counts", {}).get("high_or_low_over_epsilon_cent", 0)
    matched_count = result.get("matched", {}).get("rows", 0)
    print(f"{symbol}: {matched_count} matched, {count} high/low discrepancies, {len(result['errors'])} errors", flush=True)
    return result


def write_discrepancy_csv(path, discrepancies):
    flag_names = [f"{scope}_over_{threshold}_cent" for scope in ("high_or_low", "any_ohlc")
                  for threshold in ("strict", "epsilon", "rounded")]
    columns = ["symbol", "date", "volume_ratio_production_to_yahoo"] + flag_names
    columns += [f"{source}_{field}" for source in ("production", "yahoo", "delta") for field in FIELDS]
    columns += [f"rounded_cents_delta_{field}" for field in PRICE_FIELDS]
    with path.open("w", newline="") as output:
        writer = csv.DictWriter(output, fieldnames=columns)
        writer.writeheader()
        for discrepancy in discrepancies:
            row = {key: discrepancy[key] for key in columns if key in discrepancy}
            for source in ("production", "yahoo", "delta"):
                values = discrepancy["delta_production_minus_yahoo" if source == "delta" else source]
                row.update({f"{source}_{field}": values[field] for field in FIELDS})
            row.update({f"rounded_cents_delta_{field}": discrepancy["rounded_cents_delta"][field]
                        for field in PRICE_FIELDS})
            writer.writerow(row)


def parse_args():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--output-dir", required=True, type=Path, help="New output directory outside the script directory")
    parser.add_argument("--replay", type=Path, metavar="RAW_DIR", help="Read saved raw captures without network access")
    parser.add_argument("--as-of", type=dt.date.fromisoformat, default=dt.datetime.now(NY).date(),
                        help="New York date to exclude, along with all later sessions (default: today)")
    args = parser.parse_args()
    args.output_dir = args.output_dir.expanduser().resolve()
    source_dir = Path(__file__).resolve().parent
    if args.output_dir == source_dir or source_dir in args.output_dir.parents:
        parser.error("--output-dir must be outside the directory containing this script")
    if args.output_dir.exists() and (not args.output_dir.is_dir() or any(args.output_dir.iterdir())):
        parser.error("--output-dir must be new or empty to avoid overwriting evidence")
    if args.replay:
        args.replay = args.replay.expanduser().resolve()
        if not args.replay.is_dir():
            parser.error("--replay must identify a directory containing saved raw JSON captures")
    args.as_of = args.as_of.isoformat()
    return args


def main():
    args = parse_args()
    args.output_dir.mkdir(parents=True, exist_ok=True)
    if not args.replay:
        (args.output_dir / "raw").mkdir()
    started = dt.datetime.now(dt.timezone.utc).isoformat()
    with concurrent.futures.ThreadPoolExecutor(max_workers=3) as executor:
        results = list(executor.map(lambda symbol: compare_symbol(symbol, args), SYMBOLS))
    counts = {}
    for result in results:
        for key, value in result.get("counts", {}).items():
            counts[key] = counts.get(key, 0) + value
    summary = {
        "audit_started_utc": started,
        "mode": "replay" if args.replay else "live",
        "raw_capture_directory": str(args.replay or args.output_dir / "raw"),
        "session_timezone": "America/New_York",
        "excluded_on_or_after": args.as_of,
        "requests": {"production_limit": 1000, "yahoo_range": "1y", "maximum_concurrent_symbols": 3},
        "thresholds": {"strict_absolute_dollars": STRICT_THRESHOLD,
                       "epsilon_absolute_dollars": EPSILON_THRESHOLD,
                       "rounded_cents_absolute_difference_greater_than": 1},
        "symbols_requested": len(SYMBOLS),
        "symbols_without_errors": sum(not result["errors"] for result in results),
        "matched_bars": sum(result.get("matched", {}).get("rows", 0) for result in results),
        "symbols_with_high_low_discrepancies": sum(
            result.get("counts", {}).get("high_or_low_over_epsilon_cent", 0) > 0 for result in results
        ),
        "counts": counts,
        "results": [{key: value for key, value in result.items() if key != "discrepancies"}
                    for result in results],
    }
    discrepancies = sorted([row for result in results for row in result["discrepancies"]],
                           key=lambda row: (row["date"], row["symbol"]))
    high_low = [row for row in discrepancies if row["high_or_low_over_epsilon_cent"]]
    write_json(args.output_dir / "summary.json", summary)
    write_json(args.output_dir / "all-ohlc-discrepancies.json", discrepancies)
    write_discrepancy_csv(args.output_dir / "all-ohlc-discrepancies.csv", discrepancies)
    write_discrepancy_csv(args.output_dir / "high-low-discrepancies.csv", high_low)
    with (args.output_dir / "symbol-summary.csv").open("w", newline="") as output:
        writer = csv.writer(output)
        writer.writerow(["symbol", "matched_sessions", "first", "last", "high_low_discrepancies",
                         "all_ohlc_discrepancies", "errors"])
        for result in results:
            matched = result.get("matched", {})
            symbol_counts = result.get("counts", {})
            writer.writerow([result["symbol"], matched.get("rows", 0), matched.get("first"), matched.get("last"),
                             symbol_counts.get("high_or_low_over_epsilon_cent", 0),
                             symbol_counts.get("any_ohlc_over_epsilon_cent", 0), "; ".join(result["errors"])])
    print(json.dumps({key: value for key, value in summary.items() if key != "results"}, indent=2))
    errors = [(result["symbol"], error) for result in results for error in result["errors"]]
    for symbol, error in errors:
        print(f"ERROR {symbol}: {error}", file=sys.stderr)
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main())
