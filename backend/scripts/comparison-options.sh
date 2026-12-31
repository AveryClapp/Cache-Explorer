# Both launchers use the same normalized flags for compilation and provenance.
parse_comparison_options() {
  local mode=$1
  shift
  JSON_OUTPUT=""
  OPT_LEVEL="-O0"
  DEFINES=()
  INCLUDES=()
  SAMPLE_RATE="${HARDWARE_EXPLORER_SAMPLE_RATE:-${CACHE_EXPLORER_SAMPLE_RATE:-1}}"
  EVENT_LIMIT=""
  PREFETCH=""
  PREFETCH_DEGREE=""
  FAST_MODE=""
  CACHE_SEGMENTS=""
  COMPILER_PATH=""
  INPUT_FILE=""

  REPLAY=()
  VARIANTS=()
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --configs) CONFIGS="$2"; shift 2 ;;
      --json) JSON_OUTPUT="1"; shift ;;
      --incremental)
        [[ $mode == compare ]] || { usage >&2; exit 1; }
        REPLAY=(python3 "$SCRIPT_DIR/incremental-replay.py"); shift ;;
      --variant)
        [[ $mode == experiment ]] || { usage >&2; exit 1; }
        VARIANTS+=("$2"); shift 2 ;;
      --sample) SAMPLE_RATE="$2"; shift 2 ;;
      --limit) EVENT_LIMIT="$2"; shift 2 ;;
      --prefetch) PREFETCH="$2"; shift 2 ;;
      --prefetch-degree) PREFETCH_DEGREE="$2"; shift 2 ;;
      --fast) FAST_MODE="--fast"; shift ;;
      --cache-segments) CACHE_SEGMENTS="--cache-segments"; shift ;;
      --compiler) COMPILER_PATH="$2"; shift 2 ;;
      -O*) OPT_LEVEL="$1"; shift ;;
      -D) DEFINES+=("-D$2"); shift 2 ;;
      -D*) DEFINES+=("$1"); shift ;;
      -I) INCLUDES+=("-I$2"); shift 2 ;;
      -I*) INCLUDES+=("$1"); shift ;;
      --help) usage; exit 0 ;;
      -*) echo "Unknown option: $1"; usage; exit 1 ;;
      *) INPUT_FILE="$1"; shift ;;
    esac
  done

  if [[ ! -f "$INPUT_FILE" ]]; then
    echo "Error: Expected a source file: $INPUT_FILE" >&2
    exit 1
  fi
  case "${INPUT_FILE##*.}" in
    c) LANG="c" ;;
    cpp|cc|cxx|C) LANG="c++" ;;
    *) echo "Error: Unsupported extension: .${INPUT_FILE##*.}" >&2; exit 1 ;;
  esac

  PREFETCH_ARGS=()
  if [[ -n "$PREFETCH" ]]; then PREFETCH_ARGS+=(--prefetch "$PREFETCH"); fi
  if [[ -n "$PREFETCH_DEGREE" ]]; then PREFETCH_ARGS+=(--prefetch-degree "$PREFETCH_DEGREE"); fi
}
