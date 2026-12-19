"""Replay generated reference traces. Only compare binaries built on the same runner."""
import argparse
from datetime import datetime, timezone
import platform
import json
import os
from pathlib import Path
import random
from statistics import median
import subprocess
import sys
import tempfile
import time


def workload(path, pattern, count, seed):
    rng = random.Random(seed)
    # Independent 1 KiB, two-way LRU reference for the educational preset.
    sets = [[] for _ in range(8)]
    hits = accesses = 0
    with path.open("w") as stream:
        for i in range(count):
            size = 8
            thread = 1
            op = "L"
            if pattern == "sharing":
                thread = i % 2 + 1
                addr = (thread - 1) * 8
                op = "S"
            elif pattern == "mixed":
                addr = rng.randrange(40) * 64 + rng.randrange(8) * 8
                op = rng.choice("LS")
            elif pattern == "unaligned":
                addr = rng.randrange(40 * 64)
                size = rng.choice((1, 2, 4, 8, 16, 32, 64, 128))
                op = rng.choice("LS")
            elif pattern == "stride":
                addr = i * 512 % 65536
            else:
                addr = i * 8 % 65536
            for line in range(addr // 64, (addr + size - 1) // 64 + 1):
                accesses += 1
                ways = sets[line % 8]
                if line in ways:
                    hits += 1
                    ways.remove(line)
                ways.append(line)
                if len(ways) > 2:
                    ways.pop(0)
            stream.write(f"{op} {4096+addr:#x} {size} ref.c:{thread} T{thread}\n")
    return accesses, 0 if pattern == "sharing" else hits


def run(binary, path, count, pattern, expected):
    accesses, hits = expected
    with path.open("rb") as trace, tempfile.TemporaryFile() as output:
        cmd = [binary, "--config", "educational", "--json", "--prefetch", "none",
               "--cores", "2" if pattern == "sharing" else "1"]
        start = time.perf_counter()
        with subprocess.Popen(cmd, stdin=trace, stdout=output) as proc:
            _, status, usage = os.wait4(proc.pid, 0)
            proc.returncode = os.waitstatus_to_exitcode(status)
        elapsed = time.perf_counter() - start
        if proc.returncode:
            raise RuntimeError(f"{binary} exited {proc.returncode}")
        output.seek(0)
        result = json.load(output)
    l1 = result["levels"].get("l1d") or result["levels"]["l1"]
    if (result["events"], l1["hits"], l1["misses"]) != (count, hits, accesses - hits):
        raise ValueError(f"{binary} failed {pattern} reference: {l1}, expected {hits} hits")
    if pattern == "sharing" and result["coherence"]["invalidations"] != count - 1:
        raise ValueError("alternating writers did not invalidate each other's lines")
    return elapsed, usage.ru_maxrss * (1 if sys.platform == "darwin" else 1024)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("candidate", type=Path)
    parser.add_argument("--base", type=Path)
    parser.add_argument("--runs", type=int, default=5)
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--long", action="store_true")
    args = parser.parse_args()
    if args.runs < 1:
        parser.error("runs must be positive")
    binaries = {"candidate": args.candidate.resolve()}
    if args.base:
        binaries["base"] = args.base.resolve()
    report = {"seed": args.seed, "binary_bytes": {k: b.stat().st_size for k, b in binaries.items()}, "cases": []}
    report.update(timestamp=datetime.now(timezone.utc).isoformat(), commit=os.getenv("GITHUB_SHA", "local"),
                  platform=platform.system() + "-" + platform.machine())
    if os.getenv("REPLAY_BUILD_SECONDS"):
        report["build_seconds"] = float(os.environ["REPLAY_BUILD_SECONDS"])
    failed = False
    cases = [(name, 10000) for name in ("sequential", "mixed", "unaligned", "sharing", "stride")]
    cases.append(("mixed", 1000000))
    if args.long:
        cases.append(("mixed", 100000000))
    with tempfile.TemporaryDirectory() as tmp:
        for pattern, count in cases:
            path = Path(tmp) / "replay.trace"
            chunk = min(count, 1000000)
            expected = workload(path, pattern, chunk, args.seed)
            trials = {k: [] for k in binaries}
            repeats = 1 if count > chunk else args.runs
            invalid = None
            for trial in range(repeats + 1):
                for key in (reversed(binaries) if trial % 2 else binaries):
                    if key == "base" and invalid:
                        continue
                    try:
                        samples = [run(binaries[key], path, chunk, pattern, expected)
                                   for _ in range(count // chunk if trial else 1)]
                    except (ValueError, KeyError, RuntimeError) as error:
                        if key != "base":
                            raise
                        invalid = str(error)
                        print("Skipping invalid baseline:", error, file=sys.stderr)
                        continue
                    if trial:
                        trials[key].append((sum(s[0] for s in samples), max(s[1] for s in samples)))
            case = {"pattern": pattern, "events": count, "chunk": chunk}
            for key, samples in trials.items():
                if key == "base" and invalid:
                    case["base_error"] = invalid
                    failed |= count == 1000000 and repeats >= 3
                    continue
                duration = median(s[0] for s in samples)
                case[key] = {"seconds": duration, "events_per_second": round(count / duration),
                             "peak_rss_bytes": max(s[1] for s in samples)}
            if args.base and not invalid:
                ratio = case["candidate"]["seconds"] / case["base"]["seconds"]
                case["time_ratio"] = ratio
                # Process startup dominates the 10K probes. Only gate sustained replay.
                failed |= count == 1000000 and repeats >= 3 and ratio > 1.20
            report["cases"].append(case)
    print(json.dumps(report, indent=2))
    if failed:
        sys.exit("The 1M replay baseline was invalid or the candidate exceeded it by more than 20%")


if __name__ == "__main__":
    main()
