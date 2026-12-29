# Offline trace experiments

These sensitivity experiments are separate from the production reports.
Use the same trusted, complete data trace for both sides.

```sh
cmake -S backend/cache-simulator -B backend/cache-simulator/build
cmake --build backend/cache-simulator/build --target hardware-explorer-study
python3 tests/integration/check-trace-study.py
backend/cache-simulator/build/hardware-explorer-study --layout PP,EE --local 180 --remote 300 < events.trace
```

Compare two placements by repeating the command with `--pin 2:1 --pin 3:0`.
The first number is a trace thread ID. The second is the zero-based core
index across all sockets. The default scheduler uses round-robin order.
With `--scheduler performance` or `--scheduler efficiency` the next unpinned
thread goes to a core with the fewest assigned threads. Ties prefer P or E
respectively, then layout order. Pins and migrations contribute to occupancy.
Threads remain assigned through trace end. This is a placement policy, not
an OS scheduling trace.
Duplicate thread bindings, missing threads and unknown cores are rejected.
To migrate the thread issuing event 20 to core 1, use `--move 20:1`.
Events are one-based and include instructions and branches. The thread must
already have a placement. Each move drains pending stores on its old core.
A move squashes unissued wrong-path candidates for that thread. Each placed
thread reports its initial and final core. The ordered `migrationHistory`
lists each triggering event, thread ID and destination core.
Private caches stay with their cores and pages keep their homes.
Override private L1 capacities with `--p-l1-kib` and `--e-l1-kib`.
Each accepts powers of two between 1 and 256 KiB, or 48 KiB.
Use `--interleave` to assign each 4 KiB page to its page number modulo
the socket count. Compare the same mapping with first-touch placement.

- In the default model, each letter denotes a core. Commas separate sockets. Threads map to cores
  round-robin in order of first data access or prefetch record. P and E select hypothetical
  32 KiB and 16 KiB eight-way private L1 caches with 64-byte lines. A store
  invalidates peer copies. There is no SMT, shared LLC, package power
  model or vendor scheduler.
- By default, a page belongs to the first socket that accesses any part of its 4 KiB.
  Each private demand miss goes directly to that home. Each socket records
  bytes served to local and remote requesters. Service cycles sum configured
  penalties, excluding overlap. A trace without elapsed time cannot establish
  physical bandwidth. Change placement to isolate sensitivity to locality.
- `--combine-stores 4` explores treating non-atomic stores as a stream.
  Per-core FIFO buffers coalesce byte masks within a line and flush on full
  coverage, replacement, a demand read or atomic access on the core, a
  peer demand to the same line, a store from another thread on the same core,
  or EOF. Compare-exchange records are
  rejected because the format omits the write outcome.
  `coalescingFraction` is the fraction of store fragments that did not
  need a separate flush.
  `estimatedTransferBytesSaved` assumes a 64-byte transfer per flush and
  compares with a separate transfer per fragment. Both fields are absent
  if no stores qualify. These estimates do not change the independent
  demand-cache model or predict write-back traffic.
- `--speculative-prefetches` treats explicit prefetch records as candidate
  speculative fills. Prepare those records deliberately. Ordinary program
  traces cannot reveal wrong-path addresses. A newly installed line is useful
  on its first demand hit, unused on eviction or invalidation, and pending if
  still resident. Displaced demand lines are potential pollution, not proven
  additional misses. The demand-only shadow cache counts hits turned into
  misses (`addedDemandMisses`) and misses turned into hits
  (`savedDemandMisses`) for the same trace and invalidations. These fills do not establish page ownership.

- Alternatively, `--wrong-path-prefetches` accepts prepared candidate
  prefetch records directly after a branch in the same thread, before its
  next data demand. It installs them only after a misprediction by a shared
  1,024-entry bimodal predictor, initially weakly not taken. Use `--predictor`
  to select `static-not-taken`, `gshare` or `btfnt` (requires target direction).
  `--window N` allows the first N explicit candidates per wrong prediction.
  Zero in the output means all candidates until the next demand or branch.
  Supply candidate
  addresses explicitly. The replay cannot reconstruct them, simulate a reorder
  window or infer branch recovery latency.

Each core reports L1 fill traffic as `loadFillBytes`, `storeFillBytes` and
`speculativeBytes`. These can include lower-level hits. For off-chip traffic
sum `memoryReadBytes` and `memoryWriteBytes` across cores. Before a peer fills a dirty line, the owner writes
it back to memory once (`peerWritebackBytes`). A later clean eviction adds
no traffic. The model has no direct cache-to-cache forwarding. `transferGBps` divides memory reads plus writes by the supplied
duration for complete unsampled captures. This excludes invalidations, final
dirty lines and protocol overhead. Socket demand rates exclude speculative
traffic and dirty evictions.

The model rejects known truncation and stops at two million events or line
accesses, 262,144 pages or 65,536 thread IDs. A matching end marker (`completeTrailer`) only verifies
event counts after sampling. Without v2 capture metadata, `samplingCoverage`
is unknown. Keep the original capture metadata with each run.

### Time and energy assumptions

`coreTypes` totals demand accesses and misses for each core class. To study
a specific elapsed interval, pass `--elapsed-ns N` (up to four billion ns).
Use a matching, unsampled trace. Each home socket reports demand fill bytes
divided by that duration in decimal GB/s. Rates and power require a duration,
a matching end marker and capture metadata declaring a sample rate of one.

Optionally supply **both** `--p-pj` and `--e-pj` with your assumed picojoules
per demand line access. Counts times those coefficients give access energy
per core class. Dividing picojoules by nanoseconds yields milliwatts.
These estimates omit idle, compute, shared fabric and DRAM costs. No coefficient
is inferred from a CPU name. Change one input at a time and document its source.

## Single-socket hybrid model

Run `backend/scripts/cache-explore study --hybrid --layout PPEE < events.trace`.
The default hybrid layout is PE. P and E have private L1 caches of 48 and
32 KiB and private L2 caches of 1280 and 2048 KiB. They share a 30720 KiB
L3. Override capacities with `--p-l2-kib`, `--e-l2-kib` and `--l3-kib`.
These are hypothetical, non-inclusive lower-level tags. Stores invalidate
peer private copies. Dirty L1 writebacks go directly to memory. There is no
cluster sharing or lower-level latency estimate. Read `l2Hits`, `l3Hits` and
`memoryFills` as the destinations of L1 demand misses. Service cycles and
traffic count memory transfers only.

## Inferred speculation and traffic

With `--learn-wrong-path --predictor gshare`, omit explicit prefetch records.
For each branch outcome in a thread, remember up to `--window N` consecutive
ordinary loads (default 1, maximum 32). A misprediction can issue those
candidates in order from the previous visit to the predicted edge. No future data is consulted.
A new branch supersedes training and a migration discards pending training.
The first 4,096 edges are tracked. `skippedTraining` counts dropped updates.
Compare `inferredCandidates` with fills and saved or added misses. A predicted
address may already be resident. These are counterfactuals, not observed loads.

`traffic` adds demand and speculative fills as reads and dirty evictions
and peer writebacks as writes. Read/write ratio is omitted without writes.
For a complete unsampled capture, `--elapsed-ns 500000 --peak-mbps 51200`
divides the transfer rate by an assumed 51.2 GB/s. Utilization can exceed
one when the assumptions disagree. Mean bandwidth cannot prove saturation
or identify short bursts.

For interval rates, supply measured cumulative boundaries, for example
`--time-point 10:32 --time-point 40:128 --peak-mbps 2000` for a 40-event
trace. Both event numbers and elapsed nanoseconds must increase. The last
boundary must match the complete capture and any explicit duration.
`above80TimeFraction` weights intervals strictly above 80% by their duration.
`bandwidthPressure` compares the whole-run average with the assumed peak.
A low average can hide bursts, so check `peakIntervalGBps` and the individual
intervals before attributing a slowdown to available bandwidth.
