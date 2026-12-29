"""Replay generated reference traces. Only compare binaries built on the same runner."""
import argparse
from datetime import datetime, timezone
import platform
import json
import math
import os
from pathlib import Path
import random
from statistics import median
import subprocess
import sys
import tempfile
import time


def workload(path, pattern, count, seed, sets=None):
    rng = random.Random(seed)
    # Independent 1 KiB, two-way LRU reference for the educational preset.
    if sets is None:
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
        if count > 1_000_000:
            cmd = [binary.with_name("continuous-replay"), path]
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


def peak_rss(samples):
    # Never hide a missing process reading behind another trial's peak.
    return max(s[1] for s in samples) if all((s[1] or 0) > 0 for s in samples) else None


def elf_arch(binary):
    with binary.open("rb") as stream:
        header = stream.read(20)
    if len(header) != 20 or header[:4] != b"\x7fELF" or header[4] not in (1, 2) or header[5] not in (1, 2):
        raise ValueError(f"Expected an ELF executable: {binary}")
    machine = int.from_bytes(header[18:], "little" if header[5] == 1 else "big")
    bits = header[4] * 32
    name = {(3, 32): "i386", (40, 32): "arm", (62, 64): "x86_64", (183, 64): "aarch64",
            (243, 32): "riscv32", (243, 64): "riscv64"}.get((machine, bits), f"elf-{machine}-{bits}")
    return name if header[5] == 1 else name + "-be"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("candidate", type=Path)
    parser.add_argument("--base", type=Path)
    parser.add_argument("--runs", type=int, default=5)
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--max-rss-ratio", type=float,
                        help="fail if peak RSS for sustained replays exceeds this multiple of the paired base")
    parser.add_argument("--long", action="store_true")
    args = parser.parse_args()
    if args.runs < 1:
        parser.error("runs must be positive")
    if args.max_rss_ratio is not None and (
            not args.base or not math.isfinite(args.max_rss_ratio) or args.max_rss_ratio <= 0):
        parser.error("--max-rss-ratio requires --base and a finite positive ratio")
    binaries = {"candidate": args.candidate.resolve()}
    if args.base:
        binaries["base"] = args.base.resolve()
    report = {"seed": args.seed, "binary_bytes": {k: b.stat().st_size for k, b in binaries.items()}, "cases": []}
    host = platform.machine()
    process_arch = host
    if sys.platform == "darwin":
        # A translated Python process reports x86_64 even on Apple Silicon.
        if subprocess.check_output(["/usr/sbin/sysctl", "-in", "sysctl.proc_translated"], text=True).strip() == "1":
            host = "arm64"
    def architecture(binary):
        arch = host
        if sys.platform == "darwin":
            slices = subprocess.check_output(["/usr/bin/lipo", "-archs", binary], text=True).split()
            arch = process_arch if process_arch in slices else slices[0]
        elif sys.platform.startswith("linux"):
            try:
                arch = elf_arch(binary)
            except ValueError as error:
                parser.error(str(error))
        return arch

    target = architecture(binaries["candidate"])
    if args.base and architecture(binaries["base"]) != target:
        parser.error("base and candidate must target the same architecture")
    if args.long:
        runners = [binary.with_name("continuous-replay") for binary in binaries.values()]
        if not all(runner.is_file() for runner in runners):
            parser.error("--long requires continuous-replay beside each simulator")
        if args.base and runners[0].samefile(runners[1]):
            parser.error("paired --long requires distinct continuous-replay executables")
        if any(architecture(runner) != target for runner in runners):
            parser.error("continuous-replay must target the same architecture as cache-sim")
    translated = target != host
    report.update(timestamp=datetime.now(timezone.utc).isoformat(), commit=os.getenv("GITHUB_SHA", "local"),
                  host_arch=host, target_arch=target, translated=translated,
                  platform=platform.system() + "-" + target + ("-on-" + host if translated else ""))
    if args.base and os.getenv("REPLAY_BASE_SHA"):
        report["base_commit"] = os.environ["REPLAY_BASE_SHA"]
    if os.getenv("REPLAY_BUILD_SECONDS"):
        report["build_seconds"] = float(os.environ["REPLAY_BUILD_SECONDS"])
    failures = []
    if args.base:
        sizes = report["binary_bytes"]
        report["binary_size_ratio"] = sizes["candidate"] / sizes["base"]
    cases = [(name, 10000) for name in ("sequential", "mixed", "unaligned", "sharing", "stride")]
    cases.append(("mixed", 1000000))
    if args.long:
        cases.append(("mixed", 100000000))
    with tempfile.TemporaryDirectory() as tmp:
        for pattern, count in cases:
            path = Path(tmp) / "replay.trace"
            chunk = min(count, 1000000)
            if count > chunk:
                # Exact chunk repetition leaves each LRU set in the same order
                # after every pass. The second pass represents all warm passes.
                sets = [[] for _ in range(8)]
                accesses, cold = workload(path, pattern, chunk, args.seed, sets)
                _, warm = workload(path, pattern, chunk, args.seed, sets)
                expected = (100 * accesses, cold + 99 * warm)
            else:
                expected = workload(path, pattern, chunk, args.seed)
            trials = {k: [] for k in binaries}
            repeats = args.runs
            if count > chunk:
                repeats = min(3, args.runs) if args.base else 1
            sustained = count >= 1_000_000
            label = f"{count // 1_000_000}M"
            invalid = None
            for trial in range(int(count > chunk), repeats + 1):
                for key in (reversed(binaries) if trial % 2 else binaries):
                    if key == "base" and invalid:
                        continue
                    try:
                        sample = run(binaries[key], path, count, pattern, expected)
                    except (ValueError, KeyError, RuntimeError) as error:
                        if key != "base":
                            raise
                        invalid = str(error)
                        print("Skipping invalid baseline:", error, file=sys.stderr)
                        continue
                    if trial:
                        trials[key].append(sample)
            case = {"pattern": pattern, "events": count, "chunk": chunk}
            if count > chunk:
                case["mode"] = "continuous"
            for key, samples in trials.items():
                if key == "base" and invalid:
                    case["base_error"] = invalid
                    if sustained and (repeats >= 3 or args.max_rss_ratio is not None):
                        failures.append("invalid 1M replay baseline")
                    continue
                duration = median(s[0] for s in samples)
                case[key] = {"seconds": duration, "events_per_second": round(count / duration),
                             "peak_rss_bytes": peak_rss(samples)}
            if args.long and case["candidate"]["seconds"] > {10_000: .1, 1_000_000: 5, 100_000_000: 300}[count]:
                failures.append(f"{count} event {pattern} replay exceeded the nightly time budget")
            if args.base and not invalid:
                ratio = case["candidate"]["seconds"] / case["base"]["seconds"]
                case["time_ratio"] = ratio
                # Process startup dominates the 10K probes. Only gate sustained replay.
                if sustained and repeats >= 3 and ratio > 1.10:
                    failures.append(f"{label} replay more than 10% slower")
                base_rss = case["base"]["peak_rss_bytes"]
                candidate_rss = case["candidate"]["peak_rss_bytes"]
                rss_ratio = candidate_rss / base_rss if base_rss and candidate_rss else None
                case["peak_rss_ratio"] = rss_ratio
                if sustained and args.max_rss_ratio is not None:
                    if rss_ratio is None or rss_ratio > args.max_rss_ratio:
                        failures.append(f"{label} peak RSS unavailable or over the configured ratio")
            report["cases"].append(case)
    print(json.dumps(report, indent=2))
    if failures:
        sys.exit(", ".join(failures))


if __name__ == "__main__":
    main()
