#!/bin/bash
# Legacy host-artifact build, with a flag-based entrypoint. The server's
# positional entrypoint is built from source by ../../docker/build-image.sh.
set -eo pipefail
cd "$(dirname "$0")/.."
case "$(uname -m)" in
  arm64|aarch64) platform=linux/arm64 ;;
  *) platform=linux/amd64 ;;
esac

# Stream only the required files. Never overwrite the server's :latest tag.
tar -cf - docker/Dockerfile docker/sandbox-run.sh llvm-pass/build/CacheProfiler.so \
  runtime/build/libcache-explorer-rt.a runtime/cache-explorer-rt.h cache-simulator/build/cache-sim |
  docker build --platform "$platform" -f docker/Dockerfile -t cache-explorer-sandbox:legacy -
echo 'Built cache-explorer-sandbox:legacy. For the server, use ./docker/build-image.sh from the repository root.'
