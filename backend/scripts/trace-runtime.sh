# Shared by the source, binary and profile-comparison launchers.
# Normalize decimal input before doing arithmetic (including long strings of zeroes).
if [[ ! "$SAMPLE_RATE" =~ ^[1-9][0-9]{0,6}$ || "$SAMPLE_RATE" -gt 1000000 ]]; then
  echo "Sample rate must be an integer between 1 and 1000000" >&2
  exit 2
fi
if [[ -n "$EVENT_LIMIT" && ! "$EVENT_LIMIT" =~ ^[0-9]+$ ]]; then
  echo "Error: --limit must be a non-negative integer" >&2
  exit 1
fi
EVENT_LIMIT=${EVENT_LIMIT#"${EVENT_LIMIT%%[!0]*}"}
if [[ -z "$EVENT_LIMIT" || ${#EVENT_LIMIT} -gt 7 || "$EVENT_LIMIT" -gt 2000000 ]]; then
  EVENT_LIMIT=2000000
fi

# Keep program output out of the trace, including text resembling real events.
# Pin both environment spellings so the explicit CLI options win.
trace_program() {
  env HARDWARE_EXPLORER_SAMPLE_RATE="$SAMPLE_RATE" CACHE_EXPLORER_SAMPLE_RATE="$SAMPLE_RATE" \
      HARDWARE_EXPLORER_MAX_EVENTS="$EVENT_LIMIT" CACHE_EXPLORER_MAX_EVENTS="$EVENT_LIMIT" \
      HARDWARE_EXPLORER_TRACE=/dev/fd/3 CACHE_EXPLORER_TRACE=/dev/fd/3 \
      "$@"
}

run_trace() {
  trace_program "$@" 3>&1 >/dev/null
}
