# Six experiments in locality

These examples use LLVM 21 on macOS with the repository's Preview simulator.
Numbers are observations from complete traces. They do not measure wall-clock
speedups. Absolute counts can vary across toolchains, layout and scheduling.

Run `python3 tests/integration/check-case-studies.py` to verify the BVH,
particle, join and blur kernels below. The script also alternates seven native
trials per layout and checks every checksum. `medianProcessWallNs` includes
startup and output. Small kernels can spend most of that time launching.
Use the raw samples to judge noise before interpreting any difference.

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
attributing all the improvement to cache locality. Check the end marker and both event counts before comparing runs.
A shortened trace covers a different fraction of each traversal.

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

## Tree traversal · change allocation order

The [projected ray query](../../examples/case-studies/bvh.c) traverses the
same bounding-volume hierarchy with nodes scattered across an array or
allocated depth first. Adjacent rays visit many of the same subtrees. On the
Educational profile the depth-first layout reduced modeled L3 misses from
4,184 to 1,030. Both traces contained 200,696 events. The checksum was 524,800.
The trace includes tree construction. Repeat with a different number of rays
before choosing a layout for a renderer.

## Physics · group particles by cell

The [particle gather](../../examples/case-studies/particles.c) visits each
force cell four times per step, either in a permutation or in groups.
Grouping reduced modeled L1 data misses from 141,829 to 12,806 over 647,182
events. Both outputs were 1,048,336. This isolates lookup order. A full
simulation must pay for binning and preserve identity across updates.

## Database · distinguish initialization from competing writes

In the [join probe](../../examples/case-studies/join.c) two workers count
matches against a direct-address table. Aligning their progress counters
to separate 64-byte lines reduced flagged lines from 17 to 16 in one replay.
Both runs processed 108,061 events and returned 8,192 matches. The remaining
flags include writes made **before** the workers started reading the table.
Check source locations, offsets and the synchronization order before
attributing a cost to those flags. Repeat runs because scheduling varies.

### Reproducing the three kernels

Run `python3 tests/integration/check-case-studies.py` from the repository
root with the project's Clang on your path. This builds and executes all six
trusted variants, checks each known checksum and uses `--check-stdout` to
require identical instrumented output and a successful exit. It rejects
incomplete traces and requires fewer L3 misses for the compact BVH and
fewer L1 misses for the particle layout. It prints sharing counts for the
join without a directional assertion because scheduling changes those
counts. Measure native speed separately.

For manual inspection, set `name` to `bvh`, `particles` or `join`. Compare
the two JSON files in a fresh directory. Keep the compiler and preset fixed.

```bash
name=bvh
src="examples/case-studies/$name.c"
out=$(mktemp -d)
for variant in original local; do
  args=()
  if [[ $variant == local ]]; then args=(-D LOCAL_LAYOUT=1); fi
  clang -O1 -pthread "${args[@]}" "$src" -o "$out/bin"
  "$out/bin" >"$out/$variant.txt"
  backend/scripts/cache-explore "$src" -O1 --config educational --json "${args[@]}" >"$out/$variant.json"
  jq '{traceCompleteness, levels, coherence}' "$out/$variant.json"
done
cmp "$out/original.txt" "$out/local.txt"
```
