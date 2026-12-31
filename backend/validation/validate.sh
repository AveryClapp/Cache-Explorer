#!/usr/bin/env bash
exec python3 "$(dirname "$0")/../../validation/compare_cache.py" cachegrind "$@"
