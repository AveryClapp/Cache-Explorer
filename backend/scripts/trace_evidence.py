"""Shared conditions for comparing local instrumented runs."""
import os
import shutil


def selected_clang():
    compiler = os.getenv("HARDWARE_EXPLORER_CC") or os.getenv("CACHE_EXPLORER_CC") or "clang"
    return shutil.which(compiler) or compiler


def trace_environment():
    # Do not inherit instrumentation filters, sampling, or alternate artifacts.
    env = {k: v for k, v in os.environ.items()
           if not k.startswith(("HARDWARE_EXPLORER_", "CACHE_EXPLORER_"))}
    env["HARDWARE_EXPLORER_LOCAL_PASS_ONLY"] = "1"
    return env


def full_trace(result):
    end = result["traceCompleteness"]
    fidelity = result["provenance"]["fidelity"]
    capture = result.get("capture", {})
    return (capture.get("truncated", False) is False and capture.get("sampleRate", 1) == 1
            and end["endMarker"] is True and end["limitReached"] is False and not end.get("countMismatch")
            and result["events"] == end["eventsEmitted"] == end["eventsObserved"] > 0
            and fidelity["trace"] == "full" and fidelity["sampleRate"] == 1 and fidelity["cacheSegments"] is False)


def perf_counts(text, names):
    # Match perf's delimited event column exactly. Prefixes such as l2d_cache
    # and l2d_cache_refill must never select the same value.
    values = {}
    for line in text.splitlines():
        columns = [field.strip() for field in line.split(";")]
        if len(columns) < 3 or columns[2] not in names:
            continue
        name = columns[2]
        if name in values or not columns[0].isdecimal():
            raise ValueError(f"unavailable or ambiguous counter {name}")
        values[name] = int(columns[0])
    missing = set(names) - values.keys()
    if missing:
        raise ValueError("missing perf counters: " + ", ".join(sorted(missing)))
    return values
