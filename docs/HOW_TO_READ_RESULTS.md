# How to Read Hardware Explorer Results

This guide explains how to interpret Hardware Explorer Preview results without
confusing modeled evidence with hardware measurement.

With `--cache-segments`, replay can reuse a repeated segment that hit in
L1 and the TLB throughout. A fill, translation miss or coherence transfer
invalidates prior matches. Skipped hits do not update replacement order
or per-source history, so use full replay for attribution and timing.

## The Summary Panel

When you run code, you'll see a summary like this:

```
Events: 45,000 (sampled 1:1)
L1d: 98.5% hit rate (44,325 hits / 675 misses)
L2:  45.2% hit rate (305 hits / 370 misses)
L3:  89.0% hit rate (329 hits / 41 misses)
```

### What Each Number Means

**Events** counts trace records, including branch and instruction records. A single data operation can touch multiple cache lines. Multicore runs report data-cache and data-TLB traffic only. Their event counts include instructions and branches, which do not contribute to that traffic.

**Hit Rate**: Percentage of accesses found in that cache level.
- **95%+ L1 hit rate**: Excellent - your data fits in L1
- **90-95% L1 hit rate**: Good - minor optimization possible
- **<90% L1 hit rate**: Poor - significant cache misses

**Hits/Misses**: Raw counts. More misses = more latency.

In **Cache traffic**, each hit rate uses only the accesses that reached that
level. Select **Show hierarchy** to check the modeled capacity and layout.
The diagram uses the same colors as the table for each cache level.

In the web UI a lower level's hit rate is only highlighted when its misses reach
2% of all memory accesses; a 0% L2 hit rate on a few hundred accesses is noise.

### Cache Hierarchy Flow

```
CPU Request → L1 (fastest, smallest)
                ↓ miss
             L2 (medium)
                ↓ miss
             L3 (larger, shared)
                ↓ miss
             Main Memory (slow!)
```

Each miss adds latency:
- L1 hit: ~4 cycles
- L2 hit: ~12 cycles
- L3 hit: ~40 cycles
- Memory: ~200+ cycles

## Hot Lines Table

```
Line    Misses   Miss Rate
12      450      67.2%
8       125      12.5%
15      50       5.0%
```

**Line**: Source code line number causing misses.

**Misses**: Absolute count of cache misses from this line.

**Miss Rate**: Percentage of accesses from this line that missed.

### Interpreting Hot Lines

1. **High misses + high miss rate**: This line has a fundamental cache problem (e.g., strided access, random access)

2. **High misses + low miss rate**: This line runs many times but is mostly cache-friendly. The misses are just compulsory (first access to data).

3. **Low misses + high miss rate**: This line doesn't run often, but when it does, it misses. May indicate cold code path.

## Hardware Bottleneck Summary

Results open with a one-sentence summary of the estimated execution, for example:

```
651,742 estimated cycles                      Medium confidence
Memory stalls account for 19% of estimated cycles.
Top memory stall source image_blur.c:36
```

**Primary bottleneck** points at the dominant estimated stall source:
- **memory**: data-cache misses and exposed memory latency dominate.
- **branch**: branch mispredictions dominate.
- **frontend**: instruction fetch/cache stalls dominate.
- **balanced**: no single modeled stall source dominates.

**Estimated cycles** is a directional pipeline estimate, not a replacement for a cycle-accurate CPU model. Use it to compare versions of the same kernel under the same settings.

**The top source line** (`summary.topSource`) is the source line with the largest attributed share of the primary bottleneck. It is repeated in `sourceAnnotations`.

The cycle breakdown separates base execution from front-end, memory and
branch stalls. Its values are modeled cycles. IPC is the modeled number
of instructions per cycle. Open **CPU execution** to see the underlying
instruction count and branch prediction errors. **Cache and timing** shows
summed access latency before overlap, which can exceed the execution estimate.

Hot lines initially rank by estimated stall cycles when available. The gutter
follows the selected metric. The bar under each line shows its share of that
metric across all reported hot lines. Filtering by file keeps the same scale.
The colors match the editor gutter. Amber starts at 5% and red at 25%.
In baseline diff mode, the bars and gutter use neutral colors.
The change column shows the current value relative to the baseline.
Green indicates a reduction and red indicates an increase.
Total stalls include all modeled stall sources,
so a different line can lead the list for a specific bottleneck.

For multicore runs the simulator tracks up to 65,536 cache lines at once.
It retains possible false-sharing reports. Other contended lines get one
extra turn through the queue before their history can be recycled.
When `coherence.falseSharingLimited` is true, detection is partial. Thread
counts include all accesses in each retained history, even when the example
locations are sampled.

When a modified line is supplied by a peer after leaving the shared caches,
`coherence.peerFills` counts these transfers, including prefetches. The model
has no latency for them, so these reports omit aggregate `timing`. A missing
latency means the cost is unknown.

**Limited**, **Incomplete** and **Sampled** describe trace coverage. These
runs can help locate hot lines, but they do not support speedup claims.
In **Split**, check both reports before interpreting the B − A column.
For example, −200 estimated cycles means B used 200 fewer modeled cycles.
The table hides changes when either run lacks a comparable estimate.

Workload comparisons rank builds only on CPUs with complete, comparable rows
for all variants. An overall winner requires every requested CPU and a unique
lowest total. Cache service cycles are never substituted for execution cycles.

## Run details

The Run details panel explains how reproducible a result is and where
the model boundary sits.

- **Hardware** names the selected profile and profile ID.
- **Fidelity** shows whether the trace was full or sampled, and whether fast
  mode, loop caching, or prefetch modeling changed the analysis path.
- **Model** combines the hardware profile confidence with validation
  confidence.
- **Executor** shows whether the run came from the sandbox, direct local
  execution, or a cached result.
- **Compiler** and **Simulator** record the toolchain used for the result.
- **Local Repro Command** is the shortest command that should recreate the same
  analysis locally.

The hardware model contract separates fields into modeled, estimated,
metadata-only, and unsupported buckets. Treat modeled and calibrated fields as
direct simulation inputs. Treat estimated fields as useful directional
assumptions, especially when comparing variants under the same profile.

## Comparing Hardware Profiles

Use comparison mode to see how the same trace behaves under different modeled profiles:

```bash
./backend/scripts/cache-explore compare examples/image_blur.c -O2 --configs educational,intel14,zen4,m3
```

The command compiles and runs the instrumented program once, then replays the captured trace through each profile. The human output starts with a Hardware Summary table and follows with cache hit rates; `--json` keeps the full per-profile results under `configs` and adds a compact top-level `summary` array.

## The Cache Grid Visualization

The interactive grid shows L1 cache state over time.

```
Set 0: [■][■][□][□]  ← 4-way associative
Set 1: [■][□][□][□]
Set 2: [□][□][□][□]
...
```

**Colors**:
- Empty (gray): Unused cache line
- Cold (blue): Not recently accessed
- Warm (yellow): Recently accessed
- Hot (red): Just accessed
- Dirty (border): Modified, needs writeback

### What to Look For

1. **Uneven usage**: If only a few sets are hot, you may have set conflicts (aliasing)

2. **Constant eviction**: Lines rapidly cycling = working set too large for cache

3. **Dirty bits**: Many dirty lines = write-heavy code

## Multi-Core Results

When running multi-threaded code:

```
Threads: 4
Cores: 4
Coherence invalidations: 1,234
False sharing events: 3
```

**Coherence invalidations**: Times one core's write invalidated another core's cached copy. Some is normal; excessive indicates contention.

**Possible false sharing** counts retained cache lines touched by multiple threads at different starting offsets, including at least one write. Accesses can overlap, happen during initialization or involve intentionally shared data. The simulator groups advice by source location and keeps the individual lines in the JSON report.

## False Sharing Visualization

```
Cache Line 0x7fff5000
[T1][T1][T2][T2][  ][  ][  ][  ]...
 ^--- Thread 1 writes here
       ^--- Thread 2 writes here (SAME CACHE LINE!)
```

Even though threads access different bytes, they share a cache line. A write can invalidate a copy still resident on another core.

If independent counters are active together, test separate cache lines and measure the impact. This example assumes 64-byte lines and four-byte integers.
```c
struct Data {
    int thread1_counter;
    char padding[60];  // Ensures next field is on different cache line
    int thread2_counter;
};
```

## Suggestions Panel

Hardware Explorer provides optimization suggestions:

```
[MEDIUM] false_sharing at line 45
  Threads touched different offsets in the same cache line, including a write
  Check whether the fields are independent and active together.

[MEDIUM] poor_locality overall
  L1 miss rate is 45%
  Fix: Review data structure layout
```

**Severity levels** indicate which suggestions to investigate first. The simulator does not measure the speedup from a proposed change.

- HIGH indicates a strong signal in this run.
- MEDIUM indicates a pattern worth checking.
- LOW indicates a lower-priority opportunity.

## Common Patterns and Fixes

### Pattern 1: Column-Major Access
**Symptom**: High L1 miss rate on array access
**Cause**: Accessing `arr[j][i]` instead of `arr[i][j]`
**Fix**: Swap loop order

### Pattern 2: Linked List Traversal
**Symptom**: Every access misses L1
**Cause**: Pointer chasing defeats prefetcher
**Fix**: Use arrays or arena allocation

### Pattern 3: False Sharing
**Symptom**: High coherence invalidations, poor multi-threaded scaling
**Cause**: Thread-local data on shared cache lines
**Fix**: Align data to cache line boundaries

### Pattern 4: Working Set Too Large
**Symptom**: L1 misses, but L2 hits well
**Cause**: Active data exceeds L1 size
**Fix**: Block/tile algorithms, reduce working set

## Tips for Analysis

1. **Start with L1 miss rate** - It's the most impactful

2. **Check hot lines first** - Focus on the biggest offenders

3. **Use educational config** - Smaller caches make problems obvious

4. **Compare before/after** - Use diff mode to validate fixes

5. **Profile realistic input** - Cache behavior depends on data size

## Model Confidence

Use the trust label and model contract attached to each result. Historical
Intel Xeon cache measurements do not guarantee accuracy for the default Intel,
AMD, or Apple profiles, and estimated cycles should only be used for
same-workload directional comparisons. See [VALIDATION.md](VALIDATION.md) and
[HARDWARE_MODEL_CONTRACT.md](HARDWARE_MODEL_CONTRACT.md).

## Next Steps

- [Cache Optimization Patterns](OPTIMIZATION_PATTERNS.md) - Specific techniques
- [Quick Start Guide](QUICK_START.md) - Getting started
- [Hardware Validation](VALIDATION.md) - Accuracy methodology

### Reading trace order

Under **Memory behavior → Access timeline**, each column covers a consecutive
range of demand data accesses. Windows merge in pairs up to 32 columns.
Select L1 hits, L1 misses or DRAM fills for the upper bars, shown as a fraction of all demand accesses in each
interval. The heatmap tracks the first 16 distinct cache lines, including
stack traffic. Brightness uses the square root of the touch count relative
to the hottest cell. Select a column to read the counts. Choose a cache level from **Map** to
see which sampled lines were resident at interval boundaries. The axis represents
trace order. When every interval has a positive cycle estimate, select
**Estimated cycles** for proportional widths. Each column still covers a
demand range. **Interval target** combines adjacent windows through the first
recorded boundary at or beyond the requested number of estimated cycles.
The final interval can be shorter. Counts are summed before computing rates.
**Demand fill bandwidth** divides DRAM demand fills times cache line size
by estimated cycles. The chart scales to the peak across all intervals,
including those outside the zoomed view. This estimate omits writebacks
and prefetch traffic. Physical bandwidth requires a separate measurement.
Choose a source to jump to its code or expand the top three
to see all retained sources with misses in the interval. Each count covers just the selected interval. The addresses
table shows the occupied way in L1D, L2 and L3 after the last demand in each
interval. **Last touch** jumps to the last observed demand in that interval
when its source was retained and the corresponding file is open. A dirty L1
marker means the sampled line had a pending write. These snapshots do not
recover intermediate states or per-core coherence history.
For native sampling use `cache-explore examples/matrix_col.c --json --timeline-cycles 10000`.
The sampler closes each interval at the first demand that meets the target,
then restarts its estimate from that boundary. After 32 intervals it folds
pairs together and doubles the target. `intervalTargetCycles` gives the
final target. Actual endpoints are in `endCycles`. A program without
instruction counts cannot use this mode.
Work after the final demand contributes to the total estimate
and appears separately as trailing cycles. Victim buffers
are excluded. Unknown means the line had not been sampled yet. A prefetch
can install a line before its first demand. Cycles are cumulative model estimates when the trace includes
instructions. Zoom follows the selected interval without changing the sample.
The table also shows the corresponding set and **final** L1 residency when a
single-core snapshot is available. A line may have been evicted since the
selected interval. SVG, PNG and CSV exports include addresses. The CSV records
inclusive access ranges, misses, fills and per-address touch counts.

Segment replay skips repeated work, so access totals remain available
but latency is omitted. A binary hotspot with one or more peer fills
has no stall estimate. Its `peerFills` count explains the missing value,
including when other accesses at the same site went to DRAM.

Per-source transitions compare successive cache-line bases for that source.
For longer runs, **Last 1,000 accesses here** shows the 999 most recent
transitions at that location. Advice follows the selected range.
Forward and reverse move exactly one line. Repeated stride requires two
matching non-unit strides. Other changes do not establish random access.
Advice requires a full, unsampled trace without cached segments and at
least 16 accesses at the location. A pattern must account for more than
half the successive transitions. Load and store fill counts identify what
triggered a fill. A store that allocates a line can require a memory read.
These counts exclude writebacks and cannot measure bus direction.

**Topology & coherence** ranks lines by copies invalidated per access.
The matrix attributes each copy to the writing core. One store can invalidate
multiple peer copies. The percentage counts that store only once. The per-core counts describe the retained tracking window. Inspect
offsets before inferring false sharing. Small local runs can also inspect the
final L1 grid by core under **Cache and timing**. Grids larger than 4,096
entries, bulk comparisons and sandbox responses omit that snapshot.

Under **Coherence timeline**, select a cache line to follow the peer's
state before and after each retained snoop. The sequence counts cross-core
events. A modified-data forward is a separate transfer, without a second
state transition. The most recent 256 events are available.

To inspect the full L1 grid after an individual trace event, run
`backend/cache-simulator/build/cache-sim --json --at-event 120 < run.trace`.
The simulator reads the entire input to preserve core assignment, then
replays through event 120 inclusive. It requires a matching end marker.
`replayBoundary` distinguishes the prefix from the input. Trace completeness
refers to the input. These are one-based trace records including instructions
and branches, distinct from snoop sequence numbers or hardware cycles.
