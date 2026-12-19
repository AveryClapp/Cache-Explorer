#!/bin/bash
# Both Rust pipelines must honor the optimization level in the run report.
set -euo pipefail
cd "$(dirname "$0")/../.."
tmp=$(mktemp -d)
trap 'rm -f "$tmp/walk.rs"; rmdir "$tmp"' EXIT
cat > "$tmp/walk.rs" <<'RS'
fn main() {
    let mut sum = 0u64;
    for i in 0..8192u64 { sum += i; }
    println!("{}", sum);
}
RS

events() {
  backend/scripts/cache-explore "$1" "$2" --config educational --json |
    jq -er --arg opt "$2" 'select(.provenance.source.optLevel == $opt and .events > 0) | .events'
}

for source in "$tmp/walk.rs" examples/array_walk_rust.rs; do
  debug=$(events "$source" -O0)
  release=$(events "$source" -O3)
  echo "$source: -O0 $debug events, -O3 $release events"
  [[ "$debug" != "$release" ]]
done
