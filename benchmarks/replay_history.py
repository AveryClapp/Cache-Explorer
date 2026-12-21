"""Collect matched 1M run artifacts into a JSON time series and a static chart."""
import argparse
from html import escape
import json
from pathlib import Path

def summarize(path):
    report = json.loads(path.read_text())
    case = next(c for c in report["cases"] if c["events"] == 1_000_000 and c["pattern"] == "mixed")
    return {key: report[key] for key in ("timestamp", "commit", "seed", "platform")} | {
        "binary_bytes": report["binary_bytes"]["candidate"],
        "build_seconds": report.get("build_seconds"),
        **case["candidate"],
    }

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("reports", nargs="+", type=Path)
    args = parser.parse_args()
    series = sorted(map(summarize, args.reports), key=lambda r: r["timestamp"])
    if len({(r["platform"], r["seed"]) for r in series}) != 1:
        parser.error("Select one runner platform and workload seed")
    Path("history.json").write_text(json.dumps(series, indent=2) + "\n")
    peak = max(r["events_per_second"] for r in series)
    with Path("history.html").open("w") as page:
        print('''<!doctype html><meta charset="utf-8"><title>Replay history</title>
<style>body{font:1rem system-ui;margin:3%}td,th{text-align:left;padding:.5em}meter{width:12em}</style>
<h1>Mixed replay · 1 million events</h1>
<p>Runner capacity varies. Use the paired PR check to judge a regression.</p>
<table><thead><tr><th>UTC<th>Commit<th>Events/s<th>Peak RSS (bytes)<th>Binary (bytes)<th>Build (s)</thead><tbody>''', file=page)
        for row in series:
            speed = int(row["events_per_second"])
            rss = int(row["peak_rss_bytes"]) if row["peak_rss_bytes"] else "Unavailable"
            print("<tr><td>", escape(row["timestamp"]), "<td>", escape(row["commit"][:10]),
                  f'<td><meter value="{speed}" max="{peak}"></meter> {speed:,}',
                  "<td>", rss, "<td>", int(row["binary_bytes"]),
                  "<td>", escape(str(row["build_seconds"] or "—")), file=page)
        print("</tbody></table>", file=page)

if __name__ == "__main__":
    main()
