#!/usr/bin/env bash
# Use the selected compiler even if an incompatible clang wins PATH.
set -eu
root="$(cd "$(dirname "$0")/../.." && pwd)"
cli="$root/backend/scripts/hardware-explore"
tmp="$(mktemp -d)"
trap 'rm -f "$tmp"/{clang,clang++,Makefile,hello,hello.c,hello.cpp,hello.o,hello-cxx.o,summary.json,summary.html,CacheProfiler-*.so}; rmdir "$tmp"' EXIT
export HARDWARE_EXPLORER_CC="${HARDWARE_EXPLORER_CC:-$(command -v clang)}"
export HARDWARE_EXPLORER_CXX="${HARDWARE_EXPLORER_CXX:-$(command -v clang++)}"
cd "$tmp"
python3 - "$cli" <<'PYTEST'
import subprocess, sys
help_text = subprocess.check_output([sys.argv[1], 'compare', '--help'], env={'PATH': '/usr/bin:/bin'}, timeout=5)
assert b'Usage: cache-explore compare' in help_text
PYTEST
echo '{"events":1,"levels":{"l1d":{"hits":1,"misses":0},"l2":{"hits":0,"misses":0,"hitRate":null},"l3":{"hits":null,"misses":null,"hitRate":null}}}' > summary.json
"$cli" report --json summary.json -o summary.html
test "$(grep -c '>N/A<' summary.html)" = 2
test "$(grep -c 'class="cache-bar"' summary.html)" = 1
printf '#!/bin/sh\nexit 42\n' > clang
cp clang clang++
chmod +x clang clang++
export PATH="$tmp:$PATH"
printf '%s\n' '#include <stdio.h>' 'int main(void) { puts("L 0x12340 4 noise.c:12 T1"); volatile int n = 4; return n - 4; }' > hello.c
cp hello.c hello.cpp
"$cli" cc -c hello.c -o hello.o
"$cli" c++ -c hello.cpp -o hello-cxx.o
printf 'CC = false\nCXX = false\nhello:\n\t$(CC) -c hello.c -o hello.o\n\t$(CXX) hello.o -o hello\n' > Makefile
"$cli" make hello
./hello 2>&1 | grep 'hardware-explorer-end'

# Program stdout cannot inject trace records. Explicit options override inherited settings.
for mode in run make; do
  args=(run --sample 1 ./hello)
  if [[ $mode == make ]]; then args=(make hello --run ./hello); fi
  HARDWARE_EXPLORER_SAMPLE_RATE=10 "$cli" "${args[@]}" --json |
    node -e 'const r = JSON.parse(require("fs").readFileSync(0)); const assert=require("assert");
      assert(r.traceCompleteness.endMarker); assert(!JSON.stringify(r).includes("noise.c"));
      if (process.argv[1] === "run") assert(r.events > 0 && r.events === r.traceCompleteness.eventsObserved)' "$mode"
done

# An explicit LLVM directory takes priority over both PATH and the exported default.
HARDWARE_EXPLORER_CXX="$tmp/clang++" "$cli" hello.cpp --compiler "$(dirname "$HARDWARE_EXPLORER_CC")" --json --prefetch stream |
  node -e 'const r = JSON.parse(require("fs").readFileSync(0)); require("assert").equal(r.prefetch.degree, 2)'

# Simulate a release installation with only the cached plugin available.
major=$("$HARDWARE_EXPLORER_CC" --version | sed -n '1s/.*clang version \([0-9]*\).*/\1/p')
platform=$(uname -s | tr '[:upper:]' '[:lower:]')-$(uname -m | sed 's/x86_64/x64/;s/aarch64/arm64/')
plugin="$root/build/backend/llvm-pass/CacheProfiler.so"
[[ -f "$plugin" ]] || plugin="$root/backend/llvm-pass/build/CacheProfiler.so"
cached="$tmp/CacheProfiler-llvm$major-$platform.so"
cp "$plugin" "$cached"
chmod +x "$cached"
HARDWARE_EXPLORER_PASS="$tmp/missing.so" HARDWARE_EXPLORER_CACHE_DIR="$tmp" \
  "$cli" compare hello.cpp --configs intel,amd --json --prefetch stream |
  node -e 'const r = JSON.parse(require("fs").readFileSync(0)); require("assert").equal(r.configs.intel.prefetch.degree, 2)'
