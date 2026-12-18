#!/bin/bash
# Validate Against Baseline Script
# Compares Cache Explorer simulator against saved hardware baseline
# Can run anywhere (doesn't require perf)
#
# Usage: ./validate-against-baseline.sh [baseline-file]
#
# Exit codes:
#   0 - All benchmarks within threshold
#   1 - Some benchmarks exceed threshold

set -e

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_ROOT="$(dirname "$SCRIPT_DIR")"
CACHE_EXPLORE="${CACHE_EXPLORE:-$PROJECT_ROOT/backend/scripts/cache-explore}"
BENCHMARKS_DIR="$SCRIPT_DIR/benchmarks"
BASELINES_DIR="$SCRIPT_DIR/baselines"

# Colors
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;36m'
NC='\033[0m'

# Threshold for pass/fail (percentage points)
THRESHOLD=5

# Find baseline file
BASELINE_FILE="$1"
if [[ -z "$BASELINE_FILE" ]]; then
    # Use most recent baseline if not specified
    BASELINE_FILE=$(ls -t "$BASELINES_DIR"/*.json 2>/dev/null | head -1)
fi

if [[ -z "$BASELINE_FILE" ]] || [[ ! -f "$BASELINE_FILE" ]]; then
    echo -e "${RED}Error: No baseline file found${NC}"
    echo "Run validate-hardware.sh --update-baseline on a Linux server first,"
    echo "or specify a baseline file: $0 path/to/baseline.json"
    exit 1
fi

# Check cache-explore exists
if [[ ! -x "$CACHE_EXPLORE" ]]; then
    echo -e "${RED}Error: cache-explore not found at $CACHE_EXPLORE${NC}"
    echo "Run ./scripts/build.sh first"
    exit 1
fi

# Both historical flat records and current per-level records use percentages.
exec python3 - "$BASELINE_FILE" "$CACHE_EXPLORE" "$BENCHMARKS_DIR" "$THRESHOLD" <<'PYTHON'
import json
import pathlib
import subprocess
import sys

path, cli, directory, threshold = sys.argv[1:]
with open(path, encoding="utf8") as stream:
    baseline = json.load(stream)
profile = baseline.get("simulator_config")
options = []
if not profile and "8488C" in baseline.get("hardware", ""):
    profile = "xeon8488c"
    options = ["--prefetch", "adaptive"]
if not profile:
    sys.exit("Missing simulator_config for hardware baseline")

print(f"Baseline: {path} ({profile})")
failed = False
for name in "sequential strided_16 strided_64 random matrix_row matrix_col linked_list working_set".split():
    record = baseline["benchmarks"].get(name, {})
    l1 = record.get("l1", record)
    reference = l1.get("hardware_hit_rate")
    if type(reference) not in (float, int) or not 0 <= reference <= 100 or l1.get("hardware_loads", 1) <= 0:
        sys.exit(f"{name}: missing or invalid L1 hardware measurement")
    command = [cli, str(pathlib.Path(directory) / (name + ".c")), "--config", profile, "-O2", *options, "--json"]
    result = json.loads(subprocess.check_output(command, timeout=120))
    trace = result.get("traceCompleteness", {})
    if trace.get("endMarker") is not True or trace.get("limitReached") or trace.get("countMismatch"):
        sys.exit(f"{name}: cannot validate against a partial or unverified trace")
    cache = result["levels"]["l1d"]
    total = cache["hits"] + cache["misses"]
    if total <= 0:
        sys.exit(f"{name}: no simulated L1 accesses")
    predicted = 100 * cache["hits"] / total
    delta = predicted - reference
    passed = abs(delta) <= float(threshold)
    failed |= not passed
    print(f"{name:14} predicted {predicted:6.2f}%  measured {reference:6.2f}%  {delta:+6.2f} pp  {'PASS' if passed else 'FAIL'}")
sys.exit(int(failed))
PYTHON
