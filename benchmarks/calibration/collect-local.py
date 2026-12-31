"""Measure the bundled workloads on this host. Never generate a calibration claim."""
import argparse
from datetime import datetime, timezone
from hashlib import sha256
import json
import os
from pathlib import Path
import platform
import re
import shutil
from statistics import median
import subprocess
import sys
import tempfile
import time

ROOT = Path(__file__).resolve().parents[2]
CLI = ROOT / "backend/scripts/cache-explore"
sys.path.insert(0, str(CLI.parent))
from trace_evidence import full_trace, perf_counts, trace_environment
# Only these trusted, checked-in programs and compiler defines are executable.
CASES = {
    "image-blur-stencil": ("image_blur.c", [
        ("row", [], b"Checksum: 33160856\n"),
        ("column", ["RUN_COLUMN_MAJOR=1"], b"Checksum: 33160856\n"),
    ]),
    "branch-pattern": ("branch_patterns.c", [
        ("predictable", [], b"350000\n"),
        ("alternating", ["RUN_ALTERNATING=1"], b"100000\n"),
    ]),
}


PERF = {"cycles": "elapsedCycles", "instructions": "retiredInstructions",
        "branches": "branches", "branch-misses": "branchMisses",
        "L1-dcache-loads": "l1DataLoads", "L1-dcache-load-misses": "l1DataLoadMisses"}


def linux_counters(text):
    counts = perf_counts(text, PERF)
    if not counts["instructions"] or not counts["cycles"]:
        raise ValueError("empty CPU counters")
    for total, misses in (("branches", "branch-misses"), ("L1-dcache-loads", "L1-dcache-load-misses")):
        if not counts[total] or counts[misses] > counts[total]:
            raise ValueError(f"inconsistent {total} counters")
    return {key: counts[event] for event, key in PERF.items()}


def measure(binary, expected, stats=None):
    command = [binary]
    if stats:
        stats.unlink(missing_ok=True)
        if platform.system() == "Linux":
            command = ["perf", "stat", "--no-big-num", "-x", ";", "-o", stats,
                       "-e", ",".join(PERF), "--", binary]
        else:
            command = ["/usr/bin/time", "-l", "-o", stats, binary]
    start = time.perf_counter_ns()
    output = subprocess.check_output(command, timeout=15, env=dict(os.environ, LC_ALL="C"))
    elapsed = time.perf_counter_ns() - start
    if output != expected:
        raise ValueError(f"unexpected output from {binary.name}")
    if not stats:
        return {"wallTimeNs": elapsed}
    # Never include the counter tool in the wall samples.
    if platform.system() == "Linux":
        return linux_counters(stats.read_text())
    counters = {}
    for label, key in [("instructions retired", "retiredInstructions"), ("cycles elapsed", "elapsedCycles")]:
        match = re.search(rf"^ *([0-9]+) +{label} *$", stats.read_text(), re.MULTILINE)
        if match and int(match[1]) > 0:
            counters[key] = int(match[1])
    return counters


def simulate(source, compiler, config, flags, reference):
    result = json.loads(subprocess.check_output([
        CLI, source, "--compiler", Path(compiler).parent, "--config", config, "-O2", *flags, "--sample", "1",
        "--limit", "2000000", "--json", "--check-stdout", reference,
    ], cwd=ROOT, timeout=90, env=trace_environment()))
    return validate(result, compiler, config, flags)


def validate(result, compiler, config, flags):
    trace = result["traceCompleteness"]
    events = result["events"]
    fidelity = result["provenance"]["fidelity"]
    tools = result["provenance"]["toolchain"]
    tool = tools["compiler"]
    hashes = {k: tools[k]["sha256"] for k in ("instrumentationPass", "runtime", "simulator")}
    if (not full_trace(result)
            or not all(re.fullmatch("[0-9a-f]{64}", digest or "") for digest in hashes.values())
            or tool.get("defines", []) != flags or fidelity["eventLimit"] != 2000000
            or tool["optLevel"] != "-O2" or not Path(tool["path"]).samefile(compiler)
            or result["profile"]["id"] != config):
        raise ValueError(f"inconsistent {config} replay with {flags}")
    l1 = result["levels"]["l1d"]
    return {"events": events, "traceCompleteness": trace, "estimatedCycles": result["summary"]["estimatedCycles"],
            "toolSha256": hashes,
            "l1DataMisses": l1["misses"], "l1DataAccesses": l1["hits"] + l1["misses"],
            "branchMispredictions": result["execution"]["branchPrediction"]["mispredictions"]}


def collect(family, compiler, runs, directory, perf=False):
    filename, variants = CASES[family]
    source = "examples/" + filename
    profiles = {}
    for config in ("intel", "amd", "apple"):
        name = family + "-" + config
        raw = (ROOT / "benchmarks/workloads" / (name + ".json")).read_bytes()
        manifest = json.loads(raw)
        if (manifest["id"] != name or manifest["config"] != config or manifest["example"] != source
                or manifest["limit"] != 2000000 or manifest["optLevel"] != "-O2"
                or [{"defines": [], **v} for v in manifest["variants"]] != [
                    {"id": key, "defines": defs} for key, defs, _ in variants]):
            raise ValueError(f"review changed workload {name} before collecting")
        profiles[config] = sha256(raw).hexdigest()

    results = {}
    for key, defines, expected in variants:
        binary = directory / key
        flags = ["-D" + define for define in defines]
        subprocess.run([compiler, "-O2", *flags, source, "-o", binary], cwd=ROOT, check=True, timeout=30)
        measure(binary, expected)
        results[key] = {"defines": defines, "stdout": expected.decode().strip(), "native": {"wallTimeNs": []}}

    for trial in range(runs):
        for key, _, expected in (variants if trial % 2 == 0 else reversed(variants)):
            binary = directory / key
            samples = measure(binary, expected)
            if perf or platform.system() == "Darwin":
                samples.update(measure(binary, expected, directory / "time.txt"))
            for metric, value in samples.items():
                results[key]["native"].setdefault(metric, []).append(value)

    for key, defines, expected in variants:
        reference = directory / "expected.txt"
        reference.write_bytes(expected)
        row = results[key]
        row["median"] = {k: median(v) for k, v in row["native"].items() if len(v) == runs}
        row["simulator"] = {cfg: simulate(source, compiler, cfg, ["-D" + d for d in defines], reference)
                            for cfg in profiles}
    return {"source": source, "sourceSha256": sha256((ROOT / source).read_bytes()).hexdigest(),
            "manifestSha256": profiles, "variants": results}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--runs", type=int, default=7)
    parser.add_argument("--perf", action="store_true", help="require separate Linux perf stat samples")
    parser.add_argument("--cpu", type=int, help="pin the collector and its subprocesses to an allowed Linux CPU")
    parser.add_argument("--power-mode", help="record the operator-reported power policy without changing it")
    args = parser.parse_args()
    if args.perf and (platform.system() != "Linux" or not shutil.which("perf")):
        parser.error("--perf requires Linux perf")
    if args.cpu is not None:
        if not hasattr(os, "sched_getaffinity") or args.cpu not in os.sched_getaffinity(0):
            parser.error("--cpu must name a CPU in the allowed Linux affinity mask")
        os.sched_setaffinity(0, {args.cpu})
        if os.sched_getaffinity(0) != {args.cpu}:
            parser.error("could not confirm the requested CPU affinity")
    if not 5 <= args.runs <= 100:
        parser.error("expected 5 to 100 trials")
    compiler = shutil.which("clang")
    if not compiler:
        parser.error("put the project's upstream clang on PATH")
    version = subprocess.check_output([compiler, "--version"], text=True).splitlines()[0]
    if "Apple clang" in version:
        parser.error("use the upstream Clang matching the LLVM plugin")
    cpu = platform.processor()
    if platform.system() == "Darwin":
        cpu = subprocess.check_output(["sysctl", "-n", "machdep.cpu.brand_string"], text=True).strip()
    host = {"cpu": cpu, "arch": platform.machine(), "os": platform.system(), "release": platform.release(),
            "reportedPowerMode": args.power_mode, "affinity": None}
    if platform.system() == "Linux":
        host["affinity"] = sorted(os.sched_getaffinity(0))
        cpuinfo = Path("/proc/cpuinfo")
        if cpuinfo.is_file():
            model = re.search(r"^model name\s*:\s*(.+)", cpuinfo.read_text(), re.MULTILINE)
            if model:
                host["cpu"] = model[1].strip()
        if args.cpu is not None:
            policy = Path(f"/sys/devices/system/cpu/cpu{args.cpu}/cpufreq")
            for field in ("scaling_governor", "scaling_min_freq", "scaling_max_freq"):
                try:
                    host[field] = (policy / field).read_text().strip()
                except OSError:
                    host[field] = None
    with tempfile.TemporaryDirectory() as tmp:
        print(json.dumps({
            "kind": "local-workload-observations", "calibrationEligible": False,
            "capturedAt": datetime.now(timezone.utc).isoformat(),
            "host": host, "perfEvents": list(PERF) if args.perf else [],
            "compiler": version, "optLevel": "-O2", "runs": args.runs,
            "scope": "One warmup, alternating whole-process wall times including launch. "
                     "Counters use separate invocations and include startup. No hardware accuracy claim.",
            "workloads": {name: collect(name, compiler, args.runs, Path(tmp), args.perf) for name in CASES},
        }, indent=2))


if __name__ == "__main__":
    main()
