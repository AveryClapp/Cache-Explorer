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
