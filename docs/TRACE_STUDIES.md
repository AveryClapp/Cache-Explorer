# Offline trace experiments

These sensitivity experiments are separate from the production reports.
Use the same trusted, complete data trace for both sides.

```sh
cmake -S backend/cache-simulator -B backend/cache-simulator/build
cmake --build backend/cache-simulator/build --target hardware-explorer-study
python3 tests/integration/check-trace-study.py
backend/cache-simulator/build/hardware-explorer-study --layout PP,EE --local 180 --remote 300 < events.trace
```

- Each letter denotes a core. Commas separate sockets. Threads map to cores
  round-robin in order of first data access or prefetch record. P and E select hypothetical
  32 KiB and 16 KiB eight-way private L1 caches with 64-byte lines. A store
  invalidates peer copies. There is no migration, SMT, shared LLC, power
  model or vendor scheduler.
- A page belongs to the first socket that accesses any part of its 4 KiB.
  Each private demand miss goes directly to that home. Each socket records
  bytes served to local and remote requesters. Service cycles sum configured
  penalties, excluding overlap. A trace without elapsed time cannot establish
  physical bandwidth. Change placement to isolate sensitivity to locality.
- `--combine-stores 4` explores treating non-atomic stores as a stream.
  Per-core FIFO buffers coalesce byte masks within a line and flush on full
  coverage, replacement, a demand read or atomic access on the core, or EOF.
  Count differences are hypothetical write transactions. They do not change
  the independent demand-cache model or predict write-back traffic.
- `--speculative-prefetches` treats explicit prefetch records as candidate
  speculative fills. Prepare those records deliberately. Ordinary program
  traces cannot reveal wrong-path addresses. A newly installed line is useful
  on its first demand hit, unused on eviction or invalidation, and pending if
  still resident. Displaced demand lines are potential pollution, not proven
  additional misses. These fills do not establish page ownership.

The model rejects known truncation and stops at two million events or line
accesses, 262,144 pages or 65,536 thread IDs. A legacy input with no trailer
has unknown coverage. Keep the original capture metadata with each run.
