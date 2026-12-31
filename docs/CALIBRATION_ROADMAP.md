# Hardware Explorer Preview Calibration Roadmap

Hardware Explorer is product-ready when it tells the truth about what it
models. It becomes lab-calibrated only when many profiles have repeatable
measurements backing the model contract.

The goal of calibration is not to replace profilers. The goal is to make the
Hardware Explorer trust packet precise enough that users can tell whether a
result is measured, modeled, estimated, descriptive metadata, or unsupported.

## Calibration Levels

- Level 0: metadata imported from public/vendor documentation, with no claim that
  the field drives results.
- Level 1: modeled in the simulator and covered by unit or golden-kernel tests.
- Level 2: measured on at least one real machine for a narrow workload family.
- Level 3: measured across multiple workload families on the named profile.
- Level 4: reproduced across multiple machines or maintainers for the same
  profile class.

A profile should use `calibrated` only for the fields that have Level 2 or
better evidence. Other fields can still be useful, but they should remain
`modeled`, `estimated`, `metadata-only`, `conditional`, or `unsupported`.

## Evidence Packet

Each calibration claim should be backed by a small evidence packet:

- Profile id and CPU identity.
- OS, compiler, LLVM/pass version, simulator/runtime hash, and run command.
- Workload manifest/source hash when a catalog workload is used.
- Counter source, such as `perf`, Instruments, VTune, or platform-specific PMU
  tooling.
- Measured counters, simulator outputs, expected relationship, observed delta,
  and pass/fail status.
- Caveats, including thermal state, power mode, virtualization, SMT, and any
  unavailable counters.

This packet can live in benchmark history artifacts first. It can move into a
formal calibration database later if hosted usage justifies it.

The checked-in packet contract lives at
`benchmarks/calibration/calibration-evidence.schema.json`. Example packets live
under `benchmarks/calibration/evidence/` and can be validated without running
benchmarks:

```bash
./backend/scripts/cache-explore calibration
./backend/scripts/cache-explore calibration --json benchmarks/calibration/evidence/*.json
```

The validator checks numeric variant relationships and excludes examples and
placeholder hashes from the coverage summary. Coverage lists submitted claims.
Independent review and physical measurements are still required for promotion.
Bundled examples exercise these claim shapes:

| Packet | Profile | Example claim | Purpose |
| --- | --- | --- | --- |
| `intel-image-blur-cache-hierarchy-example` | `intel` | cache hierarchy Level 2 calibrated | Shows the narrow shape for cache hit-rate promotion. |
| `zen4-pointer-chase-tlb-example` | `zen4` | TLB Level 2 calibrated | Shows page-size/TLB relationship evidence. |
| `m3-stream-prefetch-example` | `m3` | prefetch Level 1 modeled, bandwidth Level 1 estimated | Keeps Apple counter limits explicit. |
| `sapphirerapids-branch-frontend-example` | `sapphirerapids` | branch/frontend Level 1 estimated | Records directional evidence without claiming predictor internals. |

Files ending in `.example.json` and packet IDs ending in `-example` are fixtures.
They never count toward coverage. For Level 2 and above, validation checks the
named CPU profile, repository workload and source digests, declared variants,
and expected metric relationship. Use the full metric name in both hardware
and simulator data. A proxy counter alone cannot support a calibrated claim.

To enforce a tolerance independently of the submitted packets, add
`--max-p95=levels.l1d.hitRate:0.02` to validation. This example allows two
percentage points of absolute error at p95 in each represented profile.
Repeat for other normalized metrics. An absent requested metric fails the
check. Choose tolerances before collecting data and check the observation
counts. Use `--require-coverage` separately to enforce all six datasets.

Each packet needs an independent capture. For the same CPU, workload, variant
and metric, the validator rejects repeated timestamps or an identical counter
value and wall-time sample series. Renaming a packet does not add evidence.

Run `backend/scripts/cache-explore calibration --require-coverage --json`
to check for at least one validated Level 2 or higher calibrated claim
for each default vendor's cache hierarchy and branch prediction. The
`missingCoverage` list suggests repository workloads for each gap. Fixtures
alone should fail this check. Normal validation still accepts schema examples.

This checks for missing evidence only. A passing packet checks internal consistency. Reviewers still need to inspect
the original counter captures, host details, repeatability and variance before
promoting a model. A synthetic test can exercise these checks without measuring
any hardware.

## Subsystem Matrix

| Subsystem | Product Status | Calibration Target |
| --- | --- | --- |
| Cache hierarchy | Strong modeled surface | Validate hit/miss direction on layout, stride, pointer, and stencil workloads. |
| TLB | Modeled | Add page-walk and huge-page workload evidence where counters exist. |
| Prefetch | Modeled/estimated | Compare prefetch-off, stream, stride, and irregular access workloads. |
| Coherence | Modeled for multicore traces | Keep smoke coverage default-safe; run heavy false-sharing stress only on dedicated machines. |
| Branch prediction | Estimated | Calibrate directional branch-pattern deltas, not exact mispredict counts. |
| Pipeline/cycles | Estimated | Validate broad cycle ordering, not absolute wall-clock timing. |
| Memory bandwidth/MLP | Metadata or estimated | Add bandwidth probes only after cache/TLB evidence is stable. |
| SIMD/vector width | Metadata with trace stats | Treat as descriptive until scheduling effects are modeled. |
| Topology/NUMA | Metadata/unsupported | Do not imply scheduling, SMT, or NUMA behavior until the engine supports it. |

## Safe Collection Workflow

Default calibration jobs should use bounded catalog workloads and preserve the
current no-stress default. The heavy stress path remains opt-in:

```bash
./backend/scripts/cache-explore workloads --verify --json \
  --history reports/workloads/history.json
```

Only run stress workloads on a machine reserved for that purpose:

```bash
./backend/scripts/cache-explore workloads --verify --include-stress --json
```

For a real-kernel spot check, prefer one small kernel with an explicit event
limit and a known profile:

```bash
./backend/scripts/cache-explore experiment examples/image_blur.c -O2 \
  --variant row \
  --variant column:RUN_COLUMN_MAJOR=1 \
  --configs educational,intel14,zen4,m3 \
  --limit 200000
```

## Promotion Rule

Do not promote a field to `calibrated` because one result looks plausible. A
field graduates only when the evidence packet proves the expected relationship,
the workload hash is stable, the run is reproducible, and the caveats are shown
in the profile trust packet.

Run **Calibration promotion check** on the proposed revision with the
reviewed p95 limits for L1 data hit rate (fraction) and branch mispredictions
(count). It requires all six measured datasets and retains the gate result
as `coverage.json` even on failure. It cannot change a profile or publish
a release. Preview CI separately checks packet integrity.

### Local observations before calibration

With the project's upstream Clang on PATH, run
`out=$(mktemp) && python3 benchmarks/calibration/collect-local.py > "$out"`
from the repository root. Build the matching pass locally first. The
collector requires its LLVM major sidecar and disables plugin downloads.
It executes only the two bundled workload pairs.
It checks their known outputs and all twelve same-compiler instrumented runs
against the Intel, AMD and Apple manifests. The native samples refer to the
one host running the command, regardless of the simulated presets.

The collector alternates variants after a warmup. Wall times include process
startup. On macOS, separate `/usr/bin/time -l` runs record retired instructions
and elapsed cycles when available. Process-wide counters include work outside
the simulated region. Neither those counters nor wall times measure L1 or
branch misses. Keep this report outside the evidence directory. It is
deliberately ineligible for calibration.

On Linux, `--perf` requires separate cycles, instructions, branches,
branch misses, L1 data loads and load misses for every trial. Unsupported
or ambiguous counters fail the collection. These process-wide counters
include startup, may be multiplexed, and cannot be directly equated with
simulated demand traffic. Use `--cpu N` to pin to an allowed Linux CPU
and record the visible governor and frequency bounds when available.
`--power-mode NAME` records the operator's description without changing
host settings. Missing policy data stays unknown.

### Submitting measured evidence

Start with `image-blur-stencil-{intel,amd,apple}` and
`branch-pattern-{intel,amd,apple}`. Run the same source and variant defines
natively without instrumentation for reference counters and wall time. Record
the exact compiler options, `machine.powerMode`, affinity, warmups, background
load and frequency policy in `benchmarkControls`. Repeat at least five times,
alternating variants. Store all measured durations as positive integer
`wallTimeNs` samples per variant. Document any unavailable counters or multiplexing.

Record one literal `workload.command` with the manifest source, optimization,
one profile, and the exact `--variant` specs including defines. For separate
`--config` invocations use the first as `workload.command` and set `command`
on each measurement that uses different `-D` flags. Use plain space-separated
arguments. Shell expressions, additional overrides and mixed profiles are
excluded from measured coverage.

Collect a complete replay with `--sample 1 --limit 2000000`. For each variant
copy `traceCompleteness` into `trace` and include the result's `events` and
`sampleRate` there. Record the manifest limit as `workload.eventLimit`. Discard
truncated runs. Compare retired branch misses against
`execution.branchPrediction.mispredictions`, recording the exact event and
scope. A cycle comparison alone cannot validate branch prediction.

Include the verified microarchitecture (for example, `Zen 4`) in `machine.cpu`
for AMD evidence. Both ends of a comparison must declare the same metric.
Predeclare a per-variant `maxAbsoluteError` in the metric's units before
collecting measurements. For example, 0.02 means two percentage points on a
0–1 hit-rate scale. Use the exact relationship key in both counter maps.
Use the median measured value and document how it was derived. Keep raw samples
with the review. Inspect the signed deviations (simulator minus hardware)
from `backend/scripts/cache-explore calibration --json packet.json`.
The `errorsByProfile` array gives sample count, median, nearest-rank p95 and
maximum absolute error separately for each profile and metric. These describe
accepted variant measurements only, not confidence intervals. Review rejected
packets and workload coverage alongside them.
The validator rejects missing controls, exceeded tolerances and mismatched
manifests. Coverage is separate for each profile. A passing packet alone
cannot promote a vendor profile or remove Preview.

Measured packets must include hexadecimal SHA-256 digests for the LLVM pass,
runtime and simulator and a version for the counter tool. Map each exact
relationship metric in `counterSource.metricCounters` to its nonempty list of
declared counter names. Use the same keys in `counterSource.metricScope`.
L1 data metrics require `demand-loads-and-stores`, including both misses
and accesses across reads and writes. Load-only counters cannot validate
a mixed trace. L1I requires `instruction-fetches`. L2 and L3 require
`l2-demand-lookups` and `l3-demand-lookups` respectively, counting only
demands reaching that level. Branch prediction requires `conditional-branches`.
These declarations describe the population. Reviewers still need to
verify the event semantics, raw counts and artifact identities on the host.
