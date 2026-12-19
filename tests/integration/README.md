# Integration Tests

Comprehensive integration tests for Cache Explorer.

## Test Suites

### 1. Hardware Presets (`test-all-presets.sh`)
Tests all 12 hardware configuration presets:
- `educational` - Small caches for learning
- `intel`, `intel14`, `xeon` - Intel processors
- `amd`, `zen3`, `epyc` - AMD processors
- `apple`, `m2`, `m3` - Apple Silicon
- `graviton` - AWS Graviton
- `rpi4` - Raspberry Pi 4

**Validates:**
- Compilation succeeds
- JSON output is valid
- Required fields are present (config, events, levels, L1D stats)
- Hit rate is reasonable (0-100%)

### 2. Core Features (`test-features.sh`)
Tests key functionality:
- **Prefetching**: All 6 policies (none, next, stream, stride, adaptive, intel)
- **Fast mode**: --fast flag
- **JSON structure**: All required output fields
- **Result provenance**: Toolchain, source, fidelity, and binary hashes
- **TLB simulation**: DTLB stats
- **Timing model**: Cycle counts
- **Execution engine**: Branch trace JSON stats
- **Hardware alias**: `--hardware` compatibility with `--config`

### 3. Golden Kernels (`test-golden-kernels.sh`)
Tests directional workload relationships that should stay true:
- Row-major matrix traversal has fewer L1D misses and modeled cycles than column-major traversal
- Sequential scan has lower average latency than pointer chasing

### 4. Workload Snapshots (`test-workload-snapshots.sh`)
Runs `cache-explore workloads --verify --json` against benchmark snapshots from `../../benchmarks/workloads/` and validates their expected relationships:
- Row-major image blur improves modeled Intel L1 data locality over column-major traversal
- Row-major matrix traversal improves locality versus column-major traversal
- Sequential array scanning has lower modeled average latency than pointer chasing
- Intel stream prefetching reduces modeled cycles and L2 misses for a sequential scan
- Alternating data branches cost more modeled execution cycles than a predictable loop branch
- Hash-table probing has worse modeled L1D locality than contiguous pool traversal
- Sequential string search has better modeled locality than binary-search probes
- Adjacent insertion-sort shifts have better modeled L1D locality than the capped quicksort partition trace
- Vector/SIMD, memory intrinsic, and atomic builtin advanced stats remain observable
  through product workload verification

These snapshots are executable benchmark metadata: example path, config, optimization level, variants, metric relationships, stable manifest/source hashes, timing, and result provenance live together.
The suite also validates that the generated history artifact can render a standalone HTML trend report for CI downloads.

### 5. Structured Experiments (`test-structured-experiment.sh`)
Starts a temporary backend and validates `/experiment` with structured variants:
- Per-variant source code for row-major versus column-major kernels
- Per-variant prefetch policy for disabled versus stream prefetching

### 6. Master Runner (`run-all-tests.sh`)
Runs all test suites and provides overall pass/fail summary.

## Running Tests

### All Tests
```bash
cd tests/integration
./run-all-tests.sh
```

### Individual Suites
```bash
./test-all-presets.sh  # Hardware presets
./test-features.sh     # Core features
./test-golden-kernels.sh  # Directional workload relationships
./test-workload-snapshots.sh  # Snapshot-driven benchmark relationships
./test-structured-experiment.sh  # Structured /experiment variants
../../backend/scripts/cache-explore workloads --verify --json  # Product verifier
../../backend/scripts/cache-explore workloads --verify --json --history reports/workloads/history.json
../../backend/scripts/cache-explore workloads --history-summary reports/workloads/history.json --html > reports/workloads/history.html
```

### From Project Root
```bash
./tests/integration/run-all-tests.sh
```

## CI Integration

Tests run automatically on:
- Every push to `main`
- Every pull request
- Multiple OS: Ubuntu, macOS
- Multiple LLVM versions: 18, 19, 20, 21

## Test Fixtures

- `simple-programs/matrix.c` - Simple matrix multiplication
  - Small enough to run quickly
  - Complex enough to exercise cache behavior
  - Deterministic results
- `../../benchmarks/workloads/image-blur-stencil-intel.json` - Image blur row/column benchmark relationship
- `../../benchmarks/workloads/prefetch-stream-intel.json` - Prefetch policy benchmark relationship

## Adding New Tests

### Add a Hardware Preset Test
Edit `PRESETS` array in `test-all-presets.sh`:
```bash
PRESETS=(
    "educational"
    "intel"
    "your_new_preset"
)
```

### Add a Feature Test
Add to `test-features.sh`:
```bash
test_feature "Your feature" --config intel --your-flag
```

### Add a New Test Suite
1. Create `test-your-suite.sh`
2. Follow existing script structure (color output, JSON validation)
3. Add to `run-all-tests.sh`

## Troubleshooting

### macOS SDK Issues
If you see `no such sysroot directory: '/Library/Developer/CommandLineTools/SDKs/MacOSX26.sdk'`:

```bash
# Fix Homebrew clang config
SDK_PATH=$(xcrun --show-sdk-path)
echo "-isysroot $SDK_PATH" > /opt/homebrew/etc/clang/arm64-apple-darwin25.cfg
```

### LLVM Version Mismatch
Ensure LLVM/clang version matches what cache-explore expects (17-21):
```bash
clang --version
```

### Missing Dependencies
```bash
# Ubuntu
sudo apt-get install ninja-build cmake jq bc

# macOS
brew install ninja cmake jq bc
```

## Expected Results

All tests should pass:
```
========================================
  Overall Summary
========================================
Test Suites Passed: 6
Test Suites Failed: 0

All tests passed!
```

Individual suite counts shift as workload coverage grows; current core counts:
- Hardware Presets: 12 tests
- Core Features: 13 tests
- Golden Kernels: 3 tests
- Workload Snapshots: 4 assertions over the executable workload catalog
