#!/usr/bin/env bash
# Local correctness pass against the reference cache and valid trace families.
set -euo pipefail
cd "$(dirname "$0")/../.."
dir=$(mktemp -d "${TMPDIR:-/tmp}/hardware-model.XXXXXXXX")
echo "Sanitized build in $dir"
cmake -S backend/cache-simulator -B "$dir" -G Ninja \
  -DCMAKE_BUILD_TYPE=Debug \
  -DCMAKE_CXX_FLAGS="-O1 -fno-omit-frame-pointer -fsanitize=address,undefined -fno-sanitize-recover=all"
cmake --build "$dir" --parallel 4 --target all hardware-explorer-study
ctest --timeout 90 --stop-on-failure --test-dir "$dir" --output-on-failure --no-tests=error
python3 tests/integration/check-replay-pair.py "$dir/cache-sim"
python3 tests/integration/check-trace-input.py "$dir/cache-sim"
python3 tests/integration/check-hierarchy.py "$dir/cache-sim"
python3 tests/integration/check-trace-study.py "$dir/hardware-explorer-study"
python3 benchmarks/regression.py "$dir/cache-sim" --seed "${1:-42}" --runs 1 > "$dir/replay.json"
