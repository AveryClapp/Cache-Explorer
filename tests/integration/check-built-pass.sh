#!/usr/bin/env bash
# Compile and execute a trusted fixture with exactly the plugin being packaged.
set -euo pipefail
[[ $# == 3 ]]
dir=$(mktemp -d)
trap 'python3 -c "import shutil,sys;shutil.rmtree(sys.argv[1])" "$dir"' EXIT
echo 'int main(void) { volatile int value = 9; return value != 9; }' > "$dir/fixture.c"
"$1" -O0 -g -fpass-plugin="$2" "$dir/fixture.c" "$3" -pthread -o "$dir/fixture"
HARDWARE_EXPLORER_OUTPUT=- "$dir/fixture" > "$dir/trace"
grep -q '^L ' "$dir/trace"
grep -q '^S ' "$dir/trace"
tail -1 "$dir/trace" | grep -Eq '^# hardware-explorer-end [1-9][0-9]* [1-9][0-9]*$'
