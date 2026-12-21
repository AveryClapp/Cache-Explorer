# Hardware Model Contract

Hardware Explorer Preview profiles expose an explicit model contract. The contract is
the product boundary between hardware facts, simulator behavior, estimates, and
profile metadata.

## Status Terms

- `calibrated`: backed by project-owned empirical validation for this profile or subsystem.
- `modeled`: consumed directly by the simulator when computing results.
- `estimated`: consumed by an approximate analytical model for directional comparisons.
- `conditional`: consumed only for matching traces or run modes.
- `metadata-only`: shown in profile details and exports, but does not affect results.
- `unsupported`: intentionally not modeled by the current engine.

## Required Profile Fields

Every profile declares these contract fields:

- `cacheHierarchy`
- `cacheReplacement`
- `cacheTiming`
- `tlb`
- `prefetch`
- `coherence`
- `branchPrediction`
- `executionPipeline`
- `memoryBandwidth`
- `memoryLevelParallelism`
- `memoryDemandPressure`
- `assumedMemoryParallelism`
- `cacheEvidence`
- `simd`
- `topology`
- `dependencyModel`
- `numa`

## Product Rule

UI panels, exports, and docs should not imply that a field affects results unless
its contract has `drivesSimulation: true`.

This keeps Hardware Explorer honest while it grows toward a Compiler Explorer-level
tool: users can inspect what was modeled, what was estimated, what was only
descriptive metadata, and what is not supported yet.

## Current Boundary

The strongest modeled surfaces are cache hierarchy, TLB, prefetch behavior,
source attribution, and MESI-style coherence for multicore traces.

The execution engine is analytical. Branch prediction and pipeline estimates are
useful for directional comparisons, but they are not measured runtime and they
do not model instruction dependencies, opcode mix, port pressure, SMT, exact
frontend decode behavior, NUMA, or OS scheduling.

[Hardware Lab](HARDWARE_LAB.md) adds effective cache/TLB overrides, selectable
teaching predictors, bounded miss explanations, explicit assumed memory
parallelism and demand bandwidth pressure. Physical preset bandwidth and maximum
MLP fields remain **metadata-only**: they are not the separate hypothetical
Lab assumptions. Pressure has no value without instruction-count evidence.
Detailed execution/memory evidence is unavailable in the multi-core streaming
engine; topology/coherence observations remain available there.

Any nonempty `profile.labOverrides` invalidates inherited calibration claims.
Server enrichment and cached replay label the scenario experimental/uncalibrated
and downgrade calibrated contract/coverage fields. Imported report text is not
accepted as calibration evidence. Prefetch lateness/pollution, NUMA and
heterogeneous scheduling remain explicitly unavailable or unsupported.

## Calibration Depth

The model contract is the product truth boundary. The calibration ladder in
[Calibration Roadmap](CALIBRATION_ROADMAP.md) defines when an individual field
can move from modeled or estimated to calibrated.

Hardware Explorer should stay honest if a profile is only partially calibrated: the
profile can expose calibrated cache geometry while keeping branch prediction,
pipeline timing, memory bandwidth, SIMD, topology, or NUMA as estimated,
metadata-only, or unsupported.

## Single-core placement and victim experiments

An exclusive demand promotes a lower hit and demotes the displaced line,
including clean victims. An inclusive L2 or L3 eviction invalidates upper
copies. NINE (neither inclusive nor exclusive) does not impose those placement
rules. Streaming and multicore use a shared lower hierarchy without
inclusion or exclusion guarantees. Read `profile.details.cache.effectiveInclusion`
for actual placement. The `inclusion` field records the profile setting.

For a controlled experiment with a trusted trace, run

```bash
backend/cache-simulator/build/cache-sim --config custom --json --prefetch none --victim-lines 4 < events.trace
```

To isolate placement effects at fixed geometry, replace `--victim-lines 4`
with `--placement inclusive`, `--placement exclusive` or `--placement nine`.
Only `nine` supports the separate victim buffer. Run the same input trace
for each setting and inspect `profile.details.cache.effectiveInclusion`.

This optional fully associative L1 data buffer holds 1–16 displaced lines.
The default is off. A hit swaps the resident line back, preserving dirty
state. It counts as an L1 miss and uses the L2 timing class without an L2
request. Inspect `victimCache.hits` and `victimCache.misses` separately.
Use a single-thread trace without segment caching or hardware overrides.
For an ARM sensitivity experiment select `--config rpi4` or `--config graviton`
with `--prefetch none --victim-lines 4`. This explicitly switches the run to
NINE placement. For a matched baseline use `--prefetch none --placement nine`
without `--victim-lines` on the same preset. Vendor
defaults stay unchanged. No physical victim-buffer size is assumed.

In multicore runs a modified peer can retain a line evicted from both
shared caches. Such a transfer refills the requester without a DRAM charge.
Peer-only transfers have no separately calibrated latency. Binary hotspots
report them as `peerFills` and streaming reports use level 6.
