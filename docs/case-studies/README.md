# Three experiments in locality

These examples use LLVM 21 on macOS with the repository's Preview simulator.
Numbers are observations from complete traces. They do not measure wall-clock
speedups. Absolute counts can vary across toolchains, layout and scheduling.

## Image processing · keep the stencil, change traversal

[image_blur.c](../../examples/image_blur.c) computes the same 3×3 blur in two
loop orders. In a row-major image, a step down a column crosses an entire
row. Interchange the two outer loops to reuse adjacent pixels.

```sh
backend/scripts/cache-explore examples/image_blur.c --config intel -O2 -D RUN_COLUMN_MAJOR=1 --json > columns.json
backend/scripts/cache-explore examples/image_blur.c --config intel -O2 --json > rows.json
jq '{traceCompleteness, l1: .levels.l1d}' columns.json rows.json
```

| Order | Events | L1 data misses | L1 data hit rate |
|---|---:|---:|---:|
| Columns | 1,901,074 | 530,344 | 60.5% |
| Rows | 248,164 | 9,614 | 95.3% |

The event count also changed substantially. Inspect the optimized code before
attributing all the improvement to cache locality. The shorter 100,000-event
workload smoke test checks ordering only. Do not use those partial counts here.

## Matrix traversal · isolate one change

Compare the [column](../../examples/matrix_col.c) and
[row](../../examples/matrix_row.c) examples with Educational at `-O0`.
The modeled L1 data miss count went from 8,214 to 518. Use the same input
size for both versions. Tiling introduces extra loop work. The
[blocking walkthrough](../videos/matrix.mp4) shows a case where a small
drop in L1 misses coincides with **more** estimated cycles.

## Two writers · change placement

The [two-thread counter example](../../examples/false_sharing.c) places
volatile counters next to each other or 64 bytes apart. With the Intel profile
at `-O1` and `ITERATIONS=1`, the smoke workload reported one shared line
before padding and zero after. This identifies a possible layout problem.
Repeat longer native trials to see whether it matters to throughput.

Reproduce the last two checks with
`backend/scripts/cache-explore workloads --verify --json`. Inspect
`matrix-layout-educational` and `false-sharing-smoke-intel`. For hardware
validation use the [profiler guide](../CHOOSING_A_PROFILER.md).
