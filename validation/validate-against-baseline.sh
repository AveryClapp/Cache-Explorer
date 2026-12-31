#!/bin/bash
exec python3 "$(dirname "$0")/hardware.py" compare "$@"
