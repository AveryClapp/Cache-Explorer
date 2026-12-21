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
