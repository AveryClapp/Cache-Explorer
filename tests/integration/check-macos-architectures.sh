#!/usr/bin/env bash
# Run from an Apple Silicon machine with Rosetta and upstream LLVM on PATH.
set -euo pipefail
cd "$(dirname "$0")/../.."
if [[ "$(uname -s)" != Darwin || "$(uname -m)" != arm64 ]]; then
  echo 'Use a native Apple Silicon shell for this architecture matrix.' >&2
  exit 2
fi
arch -x86_64 /usr/bin/true || { echo 'x86_64 translation unavailable' >&2; exit 2; }
out=$(mktemp -d "${TMPDIR:-/tmp}/hardware-explorer-macos.XXXXXXXX")
echo "Results in $out"
upstream=$(dirname "$(command -v clang)")
if "$upstream/clang" --version | grep -q 'Apple clang'; then
  echo 'Place upstream LLVM before Apple Clang on PATH.' >&2
  exit 2
fi
for toolchain in system upstream; do
  bin=/usr/bin
  if [[ "$toolchain" == upstream ]]; then bin=$upstream; fi
  "$bin/clang" --version
  for cpu in arm64 x86_64; do
    dir="$out/$toolchain-$cpu"
    for component in runtime cache-simulator; do
      build="$dir/$component"
      CC="$bin/clang" CXX="$bin/clang++" cmake -S "backend/$component" -B "$build" \
        -G Ninja -DCMAKE_BUILD_TYPE=Release -DCMAKE_OSX_ARCHITECTURES="$cpu"
      cmake --build "$build" --parallel 4
      ctest --test-dir "$build" --output-on-failure --no-tests=error
    done
    simulator="$dir/cache-simulator/cache-sim"
    lipo "$simulator" -verify_arch "$cpu"
    lipo "$dir/runtime/libcache-explorer-rt.a" -verify_arch "$cpu"
    python3 benchmarks/regression.py "$simulator" --runs 1 > "$dir/replay.json"
  done
done
