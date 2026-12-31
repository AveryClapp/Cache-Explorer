"""Local cache comparisons for trusted source files. No profile promotion."""
import argparse
from pathlib import Path
import platform
import re
import shutil
import subprocess
import sys
import tempfile

from hardware import BOUNDED_REPS, ROOT, perf, perf_counts, rate, simulate

EVENTS = {"l1d": "L1-dcache", "l1i": "L1-icache", "l3": "LLC"}


def accuracy():
    if platform.system() != "Linux":
        print("Skipping hardware comparison. Linux perf is required.")
        return
    names = ["L1-dcache-loads", "L1-dcache-load-misses"]
    print("Bounded-v1 workloads, Intel model. Simulated data accesses include stores, perf measures loads.")
    print("Benchmark       Simulator   Hardware   Delta (pp)")
    for name in ("sequential", "strided_64", "random", "matrix_row", "matrix_col"):
        source = ROOT / "benchmarks" / (name + ".c")
        flags = [f"-DREPS={BOUNDED_REPS[name]}"] if name in BOUNDED_REPS else []
        row = simulate(source, "intel", flags)["l1d"]
        counts = perf_counts(next(perf(source, names, ["-O2", *flags])), names)
        actual = rate(counts[names[0]] - counts[names[1]], counts[names[1]])
        predicted = rate(row["hits"], row["misses"])
        print(f"{name:14} {float(predicted):9.2f}% {float(actual):9.2f}% {float(predicted-actual):+9.2f}")
    print("Directional comparison only. Compiler choice and counter populations can differ.")


def measured(source, opt, runs):
    if platform.system() != "Linux" or runs < 1:
        raise ValueError("Expected Linux perf and a positive run count")
    pairs = {key: (name + "-loads", name + "-load-misses") for key, name in EVENTS.items()}
    names = [name for pair in pairs.values() for name in pair]
    totals = {key: [0, 0] for key in pairs}
    compiler = "clang++" if source.suffix in (".cpp", ".cc", ".cxx", ".C") else "clang"
    for text in perf(source, names, [opt, "-g"], runs, compiler):
        for key, pair in pairs.items():
            if key not in totals:
                continue
            try:
                values = perf_counts(text, pair)
            except ValueError:
                if key == "l1d":
                    raise
                print(f"Skipping unavailable {key} counters", file=sys.stderr)
                del totals[key]
                continue
            loads, misses = (values[event] for event in pair)
            if key != "l1d" and loads == misses == 0:
                del totals[key]
                continue
            rate(loads - misses, misses)  # Reject impossible samples before averaging.
            for i, event in enumerate(pair):
                totals[key][i] += values[event]
    return {key: (loads / runs, misses / runs) for key, (loads, misses) in totals.items()}


def cachegrind_counts(text):
    def count(label):
        matches = re.findall(r"^==\d+==\s+" + label + r":\s+([\d,]+)", text, re.M)
        if len(matches) != 1:
            raise ValueError("Missing or ambiguous Cachegrind counter " + label)
        return int(matches[0].replace(",", ""))
    return {"l1d": (count(r"D\s+refs"), count(r"D1\s+misses")),
            "l1i": (count(r"I\s+refs"), count(r"I1\s+misses")), "l2": (None, count("LLd misses"))}


def cachegrind(source):
    image = "cache-explorer-validator"
    if subprocess.run(["docker", "image", "inspect", image], stdout=subprocess.DEVNULL, timeout=30).returncode:
        subprocess.run(["docker", "build", "--platform", "linux/amd64", "-t", image,
                        ROOT.parent / "backend/validation"], check=True, timeout=600)
    with tempfile.TemporaryDirectory() as directory:
        cpp = source.suffix in (".cpp", ".cc", ".cxx", ".C")
        name = "input.cpp" if cpp else "input.c"
        shutil.copyfile(source, Path(directory) / name)
        result = subprocess.run(["docker", "run", "--rm", "--network=none", "--platform", "linux/amd64",
                                 "-v", f"{directory}:/validation:ro", image, "sh", "-ec",
                                 '"$1" -O0 -g "$2" -o /tmp/work && exec valgrind --tool=cachegrind '
                                 '--I1=1024,2,64 --D1=1024,2,64 --LL=4096,4,64 '
                                 '--cachegrind-out-file=/dev/null /tmp/work', "_", "clang++" if cpp else "clang", name],
                                capture_output=True, check=True, timeout=180)
    with tempfile.NamedTemporaryFile(prefix="cachegrind-", suffix=".txt", delete=False) as log:
        log.write(result.stdout + result.stderr)
        print("Raw output saved to", log.name)
    return cachegrind_counts(result.stderr.decode(errors="replace"))


def main():
    parser = argparse.ArgumentParser()
    commands = parser.add_subparsers(dest="mode", required=True)
    commands.add_parser("accuracy")
    commands.add_parser("cachegrind").add_argument("source", type=Path)
    native = commands.add_parser("perf")
    native.add_argument("source", type=Path)
    native.add_argument("--config", default="intel")
    native.add_argument("--runs", type=int, default=3)
    native.add_argument("-O", choices=list("0123sz"), default="0")
    args = parser.parse_args()
    if args.mode == "accuracy":
        return accuracy()
    source = args.source.resolve(strict=True)
    if args.mode == "perf":
        opt = "-O" + args.O
        hardware = measured(source, opt, args.runs)
        levels = simulate(source, args.config, [], opt)
    else:
        hardware = cachegrind(source)
        levels = simulate(source, "educational", [], "-O0")
    print("Metric             Simulation      Reference       Delta")
    for key, (loads, misses) in hardware.items():
        row = levels[key]
        total = row["hits"] + row["misses"]
        for label, predicted, actual in [("accesses", total, loads), ("misses", row["misses"], misses)]:
            if actual is not None:
                diff = f"{100*(predicted-actual)/actual:+.1f}%" if actual else "n/a"
                print(f"{key} {label:9} {predicted:14} {actual:14.1f} {diff:>11}")
        if total and loads:
            a, b = 100 * row["misses"] / total, 100 * misses / loads
            print(f"{key} miss rate {a:13.2f}% {b:13.2f}% {a-b:+8.2f} pp")
            if key == "l1d" and args.mode == "cachegrind":
                print("GOOD" if abs(a-b) < 5 else "ACCEPTABLE" if abs(a-b) < 15 else "INVESTIGATE")
    print("Reference counts include runtime overhead.")
    if args.mode == "perf":
        print("Simulated data accesses include stores. Hardware loads exclude stores. No accuracy grade assigned.")


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, KeyError, TypeError, subprocess.SubprocessError) as error:
        sys.exit(f"Cache comparison failed: {error}")
