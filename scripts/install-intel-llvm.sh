#!/usr/bin/env bash
# Intel Homebrew no longer ships an LLVM 21 bottle. Install into the runner's
# temporary directory without changing the system compiler or shell profile.
set -euo pipefail
lock="$(cd "$(dirname "$0")" && pwd)/llvm21-osx-64.lock"
cd "${RUNNER_TEMP:?}"
curl --proto '=https' --proto-redir '=https' --retry 2 --max-time 90 -fsSLo micromamba \
  https://github.com/mamba-org/micromamba-releases/releases/download/2.10.0-1/micromamba-osx-64
echo '0d6a447ffb45a422089b10da0ee284a975e3c511e8445d561ce527626c542324  micromamba' | shasum -a 256 -c -
chmod +x micromamba
MAMBA_ROOT_PREFIX="$PWD/mamba" ./micromamba create --no-rc -y --platform osx-64 \
  --prefix "$PWD/llvm" --file "$lock"
"$PWD/llvm/bin/clang" --version
