# Cache Explorer Benchmarks

## Measure simulator throughput

Build two Release binaries with the same compiler and flags. Save the first
binary outside the build directory before rebuilding. From the repository root run

```sh
python3 benchmarks/replay.py /path/to/before build/backend/cache-simulator/cache-sim
```

This runs the trusted row-major, column-major and demo examples locally. Each
trace is captured once. Replay requires byte-identical JSON and complete event
counts. The final row includes recompilation and execution of `demo-good.c`,
so it compares event counts and completion status across runs. Compilation can
change paths and addresses. Timings are wall-clock medians after one warmup
per binary, with alternating order and seven runs by default. Both trials use
the current launcher unless you pass `--baseline-cli /path/to/previous/hardware-explore`
to include changes to the launcher. Keep the runtime and plugin fixed. Use an idle host.
These numbers measure analysis throughput. They do not measure CPU model accuracy.

## Workload snapshots

Executable workload metadata lives in `workloads/`.

Each workload snapshot describes:
- the example source file
- compiler optimization level
- modeled hardware profile
- variant definitions
- expected metric relationships
- whether it is an explicit stress workload excluded from default verification

Variants may override `example`, `optLevel`, `config`, `limit`, and `prefetch`
when the relationship compares different source files, hardware settings, or
prefetch policies.

Set `"stress": true` or include the `stress` tag for long-running or
machine-sensitive workloads. Stress workloads are listed and verified only when
requested explicitly by ID or with `--include-stress`.

Relationships compare numeric JSON metrics from each variant result. Use
`missingValue` sparingly when a metric is intentionally sparse, such as comparing
an advanced vector/atomic stats object against a scalar variant that should emit
no such stats.

The integration suite runs these snapshots through `tests/integration/test-workload-snapshots.sh`.

Useful commands:

```bash
backend/scripts/cache-explore workloads
backend/scripts/cache-explore workloads --ids
backend/scripts/cache-explore workloads image-blur-stencil-intel --json
backend/scripts/cache-explore workloads image-blur-stencil-intel --commands
backend/scripts/cache-explore workloads --verify
backend/scripts/cache-explore workloads --verify --include-stress
backend/scripts/cache-explore workloads --verify --json
backend/scripts/cache-explore workloads --verify --json --history reports/workloads/history.json
backend/scripts/cache-explore workloads --history-summary reports/workloads/history.json
tests/integration/test-workload-snapshots.sh
```

## Local macOS architecture checks

With upstream Clang, CMake, Ninja and Python on PATH, run
`tests/integration/check-macos-architectures.sh` in a native Apple Silicon
shell with Rosetta installed. It builds both the runtime and simulator with
Apple Clang and upstream Clang for arm64 and x86-64, checks each architecture
and runs CTest and reference replay. Results stay in the printed temporary
directory. Translated x86-64 checks validate behavior on macOS. They cannot
establish native Intel performance or validate a Linux or Windows build.

## Reference replay in CI

Run `python3 benchmarks/regression.py path/to/cache-sim --base path/to/previous`
on Linux or macOS. The educational preset must agree exactly with a separate
LRU model for aligned and unaligned loads and stores, including accesses
that cross multiple lines. Alternating writers must invalidate
on every handoff. Vary `--seed` to repeat a specific mixed trace.

The PR check fails above 1.10 times the base median for one million events.
Paired reports also include candidate/base ratios for binary size and peak RSS.
Add `--max-rss-ratio 1.20` to reject a missing RSS reading or more than 20%
peak memory growth on sustained replays (1M and, with `--long`, 100M).
A paired long run uses up to three measured 100M trials per binary. Three
trials enable the same 10% median timing gate as the 1M run. Scheduled
runs build the last successful scheduled revision on the same runner when
available and use absolute budgets alone on the first run. Compare equivalent builds
on the same host. Each peak is the maximum across measured trials.
Shorter trials include startup and are informational. For nightly `--long` build the `continuous-replay` target
beside `cache-sim`. One process parses and replays a million-event chunk
100 times on the same simulated CPU. Each pass inherits cache and predictor
state. The reference independently counts the first cold pass and 99 warm
passes. Nightly wall-time budgets are 100 ms, 5 s and 300 s for 10K,
1M and 100M events respectively. This measures repeated steady work, excluding report generation. Artifacts include wall time, peak process RSS, executable
size and build time. Compare on one runner. These are simulator measurements,
not evidence of physical CPU accuracy.

The 1M performance gate fails if the reference binary fails correctness checks.
Scheduled runs collect recent successful scheduled artifacts into `history.json`
and `history.html`. Run `python3 benchmarks/replay_history.py path/to/*/replay.json`
to produce the same chart locally for matching seeds and platforms.

For a local Clang ASan/UBSan pass, run
`CC=clang CXX=clang++ bash tests/integration/check-model-sanitizers.sh 42`.
On macOS, select `CC=/usr/bin/clang CXX=/usr/bin/clang++` for the system sanitizer runtime.
This runs the native suite, hierarchy and trace-study contracts and seeded
valid replay families. The script prints the temporary build directory.
The optional seed selects a reproducible mixed trace.
