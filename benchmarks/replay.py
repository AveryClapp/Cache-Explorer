"""Compare cache-sim binaries on identical traces and the complete local CLI path."""
import argparse
import json
import os
from pathlib import Path
from statistics import median
from subprocess import DEVNULL, PIPE, run
from tempfile import TemporaryDirectory
from time import perf_counter

ROOT = Path(__file__).resolve().parents[1]
CLI = ROOT / "backend/scripts/hardware-explore"
OPTIONS = ["--config", "educational", "--json"]


def measure(label, args, source, trace=None):
    times = [[], []]
    expected = None
    for trial in range(args.runs + 1):  # discard one warmup per executable
        for i in (range(2) if trial % 2 == 0 else (1, 0)):
            binary = (args.baseline, args.candidate)[i].resolve()
            env = dict(os.environ, HARDWARE_EXPLORER_SIM=str(binary))
            if trace:
                trace.seek(0)
                command = [binary, *OPTIONS, "--expect-trace-end"]
            else:
                command = [args.baseline_cli if i == 0 else CLI, source, *OPTIONS]
            start = perf_counter()
            output = run(command, stdin=trace, stdout=PIPE, stderr=PIPE, env=env, check=True).stdout
            elapsed = perf_counter() - start
            result = json.loads(output)
            events = result["events"]
            end = result["traceCompleteness"]
            if not events or not end["endMarker"] or end["limitReached"] or events != end["eventsEmitted"]:
                raise ValueError(f"{label}: incomplete run {end}")
            # Recompilation can change addresses and filenames. Fixed replay must match exactly.
            actual = output if trace else events
            if expected is not None and expected != actual:
                raise ValueError(f"{label}: output mismatch for {binary}")
            expected = actual
            if trial:
                times[i].append(elapsed)
    before, after = map(median, times)
    print(f"{label:18} {events:8} {before:9.5f} {after:9.5f} {before/after:6.2f}x {events/after:11.0f}", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("baseline", type=Path)
    parser.add_argument("candidate", type=Path)
    parser.add_argument("--baseline-cli", type=Path, default=CLI, help="Previous launcher for the full CLI trial")
    parser.add_argument("--runs", type=int, default=7)
    args = parser.parse_args()
    if args.runs < 1:
        parser.error("--runs must be positive")
    print("workload             events  before_s   after_s  speedup    events/s")
    with TemporaryDirectory() as directory:
        exe = Path(directory) / "example"
        path = Path(directory) / "events.trace"
        for name in ["matrix_row", "matrix_col", "demo-good"]:
            source = ROOT / "examples" / (name + ".c")
            run([CLI, "cc", "-O0", source, "-o", exe], check=True)
            run([exe], env=dict(os.environ, HARDWARE_EXPLORER_TRACE=str(path)), stdout=DEVNULL, stderr=PIPE, check=True)
            with path.open("rb") as trace:
                measure(name, args, source, trace)
        measure("demo-good CLI", args, ROOT / "examples/demo-good.c")


if __name__ == "__main__":
    main()
