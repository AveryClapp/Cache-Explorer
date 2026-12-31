#!/bin/bash
# Master test runner for integration tests

set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"

# Color output
RED='\033[0;31m'
GREEN='\033[0;32m'
BLUE='\033[0;34m'
NC='\033[0m'

echo -e "${BLUE}========================================"
echo "  Running All Integration Tests"
echo "========================================${NC}"
echo ""

TOTAL_PASSED=0
TOTAL_FAILED=0

run_test_suite() {
    local name="$1"
    shift
    echo -e "${BLUE}Running: $name${NC}"
    if "$@"; then
        TOTAL_PASSED=$((TOTAL_PASSED + 1))
        echo -e "${GREEN}✓ $name passed${NC}"
    else
        TOTAL_FAILED=$((TOTAL_FAILED + 1))
        echo -e "${RED}✗ $name failed${NC}"
    fi
}

run_test_suite "Hardware Presets" "$SCRIPT_DIR/test-all-presets.sh"
run_test_suite "Core Features" "$SCRIPT_DIR/test-features.sh"
run_test_suite "Golden Kernels" "$SCRIPT_DIR/test-golden-kernels.sh"
run_test_suite "Workload Snapshots" "$SCRIPT_DIR/test-workload-snapshots.sh"
run_test_suite "Structured Experiments" "$SCRIPT_DIR/test-structured-experiment.sh"
run_test_suite "Server Health" "$SCRIPT_DIR/test-server-health.sh"
run_test_suite "CMake Integration" "$PROJECT_ROOT/tests/cmake-integration/run_tests.sh"
run_test_suite "Action matrix" python3 "$SCRIPT_DIR/check-action-matrix.py"
run_test_suite "Trace contracts" bash "$SCRIPT_DIR/test-trace-contracts.sh"

# Final summary
echo -e "${BLUE}========================================"
echo "  Overall Summary"
echo "========================================${NC}"
echo -e "Test Suites Passed: ${GREEN}$TOTAL_PASSED${NC}"
echo -e "Test Suites Failed: ${RED}$TOTAL_FAILED${NC}"
echo ""

if [ $TOTAL_FAILED -gt 0 ]; then
    echo -e "${RED}Some tests failed${NC}"
    exit 1
fi

echo -e "${GREEN}All tests passed!${NC}"
exit 0
