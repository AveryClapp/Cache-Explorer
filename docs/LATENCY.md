# Paired latency analysis

Use **Compare → Latency** or `hardware-explore latency` to compare timings from two builds running the same ordered events. The CPU simulator helps investigate a slowdown separately. A change in modeled cycles cannot establish a change in measured latency.

## Run a local example

From the repository root, use a C++17 compiler and Node 22.12+ or 20.19.x.

```sh
c++ -O3 -std=c++17 benchmarks/latency/book.cpp -o /tmp/book-replay
/tmp/book-replay > book.latency.csv
backend/scripts/hardware-explore latency book.latency.csv
backend/scripts/hardware-explore latency book.latency.csv --metric p99.9 \
  --budget-ns 500 --max-regression-bps 100 --json > latency-report.json
```

Open the CSV in the browser for per-run timings and event IDs. The thresholds above are examples. **Try example** uses generated values to show how one bad repeat can hide behind a favorable pooled percentile.

The native example compares linear lookup with dense tick indexing. It warms each implementation with 2,000 messages, alternates AB and BA order across six repeats, and checks the digest of replaced quantities after each message and the ending book state. One timing covers a batch of 256 updates on one side of a 128-level synthetic book, including digest work and clock overhead. It excludes feed handling, queueing, networking and order submission. The loop runs as fast as possible. Its numbers cannot establish tick-to-trade latency or capacity under load.

## Capture format

Use UTF-8, decimal integers, a comma separator and LF or CRLF. The header and records are unquoted. Use positive integer nanoseconds for elapsed time. A missing clock tick indicates inadequate resolution. Use `timeout` or `error` for failures and preserve those rows. Zero, negative, unsafe and fractional integers are rejected.

```csv
run,event_id,baseline_ns,candidate_ns
1,1,201,156
1,2,304,timeout
1,3,170,162
```

Each row must refer to the same input event for both builds. Start at run 1 and event 1. Increment both sequences contiguously, resetting the event ID for each new run. Map production IDs to these positions in a private side file if needed. The reader rejects duplicate, missing and reordered positions. Only the producer can verify the match to the actual input.

For gate checks prepend one line like the following, filling in the actual capture conditions. End the final record with a newline. The run count and number of events per run must match the plan, including failed pairs.

```text
# hardware-explorer-latency-v1 {"runs":6,"eventsPerRun":20000,"warmup":2000,"baseline":"build-a","candidate":"build-b","workload":"replay-sha256","clock":"steady_clock","boundary":"decode to handler return","host":"bench-01","order":"AB/BA alternating","build":"clang -O3, binary hashes in manifest","concurrency":"one pinned worker"}
```

Limits are 64 MiB, two million total pairs, 1,000 runs and 200 characters per metadata value. Metadata is self-reported. The report includes SHA-256 over the exact input bytes for matching artifacts. A digest alone cannot certify a producer or detect omitted events before capture.

## Interpret the report

- Tables use nearest rank, the value at one-based position `ceil(p × n)`. The pooled distribution weights successful events equally. Both samples in a pair are omitted from timings if either failed. Failure rates use all attempted pairs.
- **Change** is candidate percentile minus baseline percentile. **Paired Δ** ranks the signed, per-event differences. They can differ substantially. Positive values indicate higher latency.
- Each reported percentile needs at least ten positions above its rank. Minimum successful pairs are 20 for p50, 200 for p95, 1,000 for p99 and 10,000 for p99.9. This is a display floor. Statistical uncertainty depends on workload dependence and repeatability. The maximum is always descriptive.
- Gate checks require metadata, at least three repeats, enough pairs **in each repeat**, and zero failed events. No repeat may breach either configured limit. Equality passes. The absolute limit applies to the candidate percentile. The relative limit compares percentiles within each run in integer basis points, where 100 bp equals 1%. No threshold uses an interpolated or rounded percentage.
- JSON schema version 1 contains per-run distributions, pooled distributions, pair counts, up to ten largest positive paired deltas, metadata, digest and optional gate findings. Without limits the CLI produces a descriptive report only.

| Exit | Meaning |
| --- | --- |
| 0 | Report produced, or all requested checks passed |
| 1 | At least one repeat exceeded a limit |
| 2 | Invalid input, option or I/O failure |
| 3 | Requested check lacks sufficient evidence |

A breach on a complete repeat takes precedence over missing data in other
repeats. The report retains both the breach and the reason evidence is incomplete.
Passing the default empirical check only describes the recorded repeats.

Two optional CLI checks can withhold a pass (exit 3) when evidence is weak.

- Use `--evidence iid --metric p99 --budget-ns 500` for independent, identically
  distributed events and an absolute limit. Each run must reject a 1% or
  higher exceedance rate using the exact lower binomial tail at 0.05 divided
  by the number of runs. The corresponding tail target changes with the
  percentile. Do not use this mode for correlated ticks or relative limits.
- Use `--evidence runs` for independent, representative replay runs with
  arbitrary dependence within a run. At least 59 complete runs with no
  violations are required. At a true 95% run pass rate the chance that all
  59 pass is under 5%. This checks repeat reliability, not independence of
  events or a population latency percentile.

Choose the limit, evidence mode and sample size before collecting data.
Repeatedly testing until a pass invalidates these confidence statements.

## Before using a result for release

Capture the production boundary, include delays from scheduled arrival when assessing queueing, and preserve timeouts and drops. A closed-loop benchmark can omit the backlog that forms during a stall. Record the input digest, binary and compiler options, host CPU, microcode, kernel, affinity, NUMA placement, power policy, clock overhead and background load. Verify outputs independently. Balance execution order, repeat on isolated target hardware, compare against A/A noise and inspect individual outliers before making a release decision.

The latency reader runs in a local web worker and never submits the capture to the analysis service. Clear the report to discard the in-tab summary. Exports include supplied labels and event positions. Keep them and the original CSV in a private artifact store. The CLI works without a running server.
