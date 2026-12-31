"""Compare simulated and measured hit rates. These checks cannot promote a CPU profile."""
import argparse
from datetime import datetime, timezone
from fractions import Fraction
import json
import os
from pathlib import Path
import platform
import re
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT.parent / "backend/scripts"))
from trace_evidence import full_trace, perf_counts, trace_environment

# Keep all working sets intact. The historical suite has larger iteration
# counts, so only use these settings for new measurements and their replays.
BOUNDED_REPS = {"linked_list": 20, "sequential": 2, "working_set": 50}
CLI = os.environ.get("CACHE_EXPLORE", ROOT.parent / "backend/scripts/cache-explore")
BASELINES = ROOT / "baselines"
SUITE = "sequential strided_16 strided_64 random matrix_row matrix_col linked_list working_set".split()
LIMITS = {"l1": 5, "l2": 10}
COUNTERS = {
    "intel": ("xeon8488c", "hit_miss", "l2_rqsts.demand_data_rd_hit", "l2_rqsts.demand_data_rd_miss"),
    "amd": ("zen4", "hit_miss", "l2_cache_hits_from_dc_misses", "l2_cache_misses_from_dc_misses"),
    "arm": ("graviton3", "access_refill", "l2d_cache", "l2d_cache_refill"),
}


def rate(hits, misses):
    if any(type(n) is not int or n < 0 for n in (hits, misses)) or not hits + misses:
        raise ValueError("missing or invalid counter denominator")
    return Fraction(100 * hits, hits + misses)


def simulate(source, profile, options, opt="-O2"):
    command = [CLI, source, "--config", profile, opt, "--sample", "1", *options, "--json"]
    result = json.loads(subprocess.check_output(command, env=trace_environment(), timeout=120))
    if not full_trace(result):
        raise ValueError(f"{source.name} has a partial or unverified trace")
    return result["levels"]


def read_counts(text, names, mode):
    values = perf_counts(text, names)
    loads, misses, first, second = (values[name] for name in names)
    return {"l1": (loads - misses, misses), "l2": (first if mode == "hit_miss" else first - second, second)}


def perf(source, names, flags, runs=1, compiler="gcc"):
    with tempfile.TemporaryDirectory() as directory:
        binary, output = Path(directory) / "work", Path(directory) / "counters"
        subprocess.run([compiler, *flags, source, "-o", binary], check=True, timeout=120)
        for _ in range(runs):
            subprocess.run(["perf", "stat", "--no-big-num", "-x", ";", "-o", output,
                            "-e", ",".join(names), "--", binary], stdout=subprocess.DEVNULL,
                           env=dict(os.environ, LC_ALL="C"), timeout=120, check=True)
            yield output.read_text()


def measure(source, vendor, flags):
    _, mode, hit, miss = COUNTERS[vendor]
    names = ["L1-dcache-loads", "L1-dcache-load-misses", hit, miss]
    return read_counts(next(perf(source, names, ["-O2", *flags])), names, mode)


def host(config):
    if platform.system() != "Linux":
        raise ValueError("Linux perf required. Use validate-against-baseline.sh for saved measurements.")
    raw = subprocess.check_output(["lscpu"], text=True, env=dict(os.environ, LC_ALL="C"))
    fields = dict(line.split(":", 1) for line in raw.splitlines() if ":" in line)
    vendor = {"AuthenticAMD": "amd", "GenuineIntel": "intel"}.get(fields.get("Vendor ID", "").strip())
    if platform.machine() in ("arm64", "aarch64"):
        vendor = "arm"
    if vendor not in COUNTERS:
        raise ValueError("No L2 counters configured for this vendor")
    profile, mode, *_ = COUNTERS[vendor]
    return dict(suite="bounded-v1", hardware=fields["Model name"].strip(), vendor=vendor, architecture=platform.machine(),
                kernel=platform.release(), simulator_config=config or profile, l2_counter_mode=mode,
                date=datetime.now(timezone.utc).isoformat(), benchmarks={})


def compare(report, live):
    options = []
    profile = report.get("simulator_config")
    if not profile and "8488C" in report["hardware"]:
        profile, options = "xeon8488c", ["--prefetch", "adaptive"]
    if not profile:
        raise ValueError("missing simulator_config")
    records = report["benchmarks"]
    if report.get("suite") not in (None, "bounded-v1"):
        raise ValueError("unknown hardware validation suite")
    both = live or "l2_counter_mode" in report or "suite" in report or any("l2" in row for row in records.values())
    if report.get("suite") == "bounded-v1":
        counters = COUNTERS.get(report.get("vendor"))
        if not counters or report.get("l2_counter_mode") != counters[1]:
            raise ValueError("Expected the vendor-specific L2 counter mode")
    elif both and report.get("l2_counter_mode") == "ref_miss":
        raise ValueError("Generic cache references do not measure L2")
    passed = True
    for name in SUITE:
        source = ROOT / "benchmarks" / (name + ".c")
        repeats = BOUNDED_REPS.get(name) if report.get("suite") == "bounded-v1" else None
        flags = [f"-DREPS={repeats}"] if repeats else []
        levels = simulate(source, profile, options + flags)
        if live:
            hardware = measure(source, report["vendor"], flags)
            records[name] = {}
        for level in LIMITS if both else ("l1",):
            data = levels["l1d" if level == "l1" else level]
            predicted = rate(data["hits"], data["misses"])
            if live:
                hits, misses = hardware[level]
                actual = rate(hits, misses)
                counter = {"hardware_loads": hits + misses} if level == "l1" else {"hardware_hits": hits}
                records[name][level] = dict(counter, hardware_misses=misses, hardware_hit_rate=float(actual),
                    simulator_hit_rate=float(predicted), simulator_hits=data["hits"], simulator_misses=data["misses"])
            else:
                row = records[name].get(level, records[name] if level == "l1" else {})
                value = row["hardware_hit_rate"]
                if type(value) not in (float, int) or not 0 <= value <= 100 or row.get("hardware_loads", 1) <= 0:
                    raise ValueError(f"{name} invalid {level} hardware rate")
                if both or {"hardware_loads", "hardware_hits", "hardware_misses"} & row.keys():
                    misses = row["hardware_misses"]
                    if level == "l1" and type(row["hardware_loads"]) is not int:
                        raise ValueError(f"{name} invalid load count")
                    hits = row["hardware_loads"] - misses if level == "l1" else row["hardware_hits"]
                    if "hardware_hits" in row and (type(row["hardware_hits"]) is not int or row["hardware_hits"] != hits):
                        raise ValueError(f"{name} inconsistent {level} hits")
                    actual = rate(hits, misses)
                    # Older per-level baselines truncate their displayed rates to tenths.
                    tolerance = 1e-10 if report.get("suite") else 0.1
                    if abs(float(actual) - value) > tolerance:
                        raise ValueError(f"{name} inconsistent {level} counters")
                else:
                    print(f"{name} legacy rate only, counters unverified", file=sys.stderr)
                    actual = Fraction(str(value))
            delta = predicted - actual
            ok = abs(delta) <= LIMITS[level]
            passed &= ok
            print(f"{name:14} {level.upper()} predicted {float(predicted):6.2f}%  measured {float(actual):6.2f}%"
                  f"  {float(delta):+6.2f} pp  {'PASS' if ok else 'FAIL'}")
    return passed


def main():
    parser = argparse.ArgumentParser()
    commands = parser.add_subparsers(dest="command", required=True)
    live = commands.add_parser("measure")
    live.add_argument("--config")
    live.add_argument("--update-baseline", action="store_true")
    commands.add_parser("compare").add_argument("path", nargs="?", type=Path)
    args = parser.parse_args()
    if args.command == "compare":
        path = args.path or max(BASELINES.glob("*.json"), key=lambda p: p.stat().st_mtime_ns)
        print(f"Baseline {path}")
        return int(not compare(json.loads(path.read_text()), False))
    report = host(args.config)
    print(report["hardware"], report["vendor"], report["simulator_config"])
    if not compare(report, True):
        return 1
    if args.update_baseline:
        tag = re.sub("[^a-z0-9-]", "", report["hardware"].lower().replace(" ", "-"))[:40]
        if not tag:
            raise ValueError("missing model identifier")
        BASELINES.mkdir(exist_ok=True)
        dest = BASELINES / (tag + ".json")
        with tempfile.NamedTemporaryFile("w", dir=BASELINES, delete=False) as out:
            json.dump(report, out, indent=2)
            out.write("\n")
        os.replace(out.name, dest)
        print(f"Saved {dest}")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (OSError, ValueError, TypeError, KeyError, AttributeError, subprocess.SubprocessError) as error:
        sys.exit(f"Hardware validation failed: {error}")
