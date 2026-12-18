#!/usr/bin/env bash
# Use the selected compiler even if an incompatible clang wins PATH.
set -eu
root="$(cd "$(dirname "$0")/../.." && pwd)"
cli="$root/backend/scripts/hardware-explore"
tmp="$(mktemp -d)"
trap 'rm -f "$tmp"/{clang,clang++,Makefile,hello,hello.c,hello.cpp,hello.o,hello-cxx.o}; rmdir "$tmp"' EXIT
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
