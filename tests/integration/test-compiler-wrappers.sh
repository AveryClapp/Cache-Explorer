#!/usr/bin/env bash
# Use the selected compiler even if an incompatible clang wins PATH.
set -eu
root="$(cd "$(dirname "$0")/../.." && pwd)"
cli="$root/backend/scripts/hardware-explore"
tmp="$(mktemp -d)"
trap 'rm -f "$tmp"/{clang,clang++,Makefile,hello,hello.c,hello.cpp,hello.o,hello-cxx.o,CacheProfiler-*.so}; rmdir "$tmp"' EXIT
export HARDWARE_EXPLORER_CC="${HARDWARE_EXPLORER_CC:-$(command -v clang)}"
export HARDWARE_EXPLORER_CXX="${HARDWARE_EXPLORER_CXX:-$(command -v clang++)}"
cd "$tmp"
printf '#!/bin/sh\nexit 42\n' > clang
cp clang clang++
chmod +x clang clang++
export PATH="$tmp:$PATH"
echo 'int main(void) { volatile int n = 4; return n - 4; }' > hello.c
cp hello.c hello.cpp
"$cli" cc -c hello.c -o hello.o
"$cli" c++ -c hello.cpp -o hello-cxx.o
printf 'CC = false\nCXX = false\nhello:\n\t$(CC) -c hello.c -o hello.o\n\t$(CXX) hello.o -o hello\n' > Makefile
"$cli" make hello
./hello 2>&1 | grep 'hardware-explorer-end'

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
