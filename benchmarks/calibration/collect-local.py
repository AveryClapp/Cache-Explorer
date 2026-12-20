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
import tempfile
import time

ROOT = Path(__file__).resolve().parents[2]
CLI = ROOT / "backend/scripts/cache-explore"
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


def trace_environment():
    # Do not inherit instrumentation filters, sampling, or alternate artifacts.
    env = {k: v for k, v in os.environ.items()
           if not k.startswith(("HARDWARE_EXPLORER_", "CACHE_EXPLORER_"))}
    env["HARDWARE_EXPLORER_LOCAL_PASS_ONLY"] = "1"
    return env


def measure(binary, expected, stats=None):
    command = [binary]
    if stats:
        command = ["/usr/bin/time", "-l", "-o", stats, binary]
    start = time.perf_counter_ns()
    output = subprocess.check_output(command, timeout=15, env=dict(os.environ, LC_ALL="C"))
    elapsed = time.perf_counter_ns() - start
    if output != expected:
        raise ValueError(f"unexpected output from {binary.name}")
    if not stats:
        return {"wallTimeNs": elapsed}
    # Separate invocation keeps the macOS time utility out of the wall samples.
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
    if (not trace["endMarker"] or trace["limitReached"] or trace.get("countMismatch")
            or not all(re.fullmatch("[0-9a-f]{64}", digest or "") for digest in hashes.values())
            or not events or events != trace["eventsEmitted"] or events != trace["eventsObserved"]
            or fidelity["trace"] != "full" or fidelity["sampleRate"] != 1 or fidelity["cacheSegments"]
            or tool.get("defines", []) != flags or fidelity["eventLimit"] != 2000000
            or tool["optLevel"] != "-O2" or not Path(tool["path"]).samefile(compiler)
            or result["profile"]["id"] != config):
        raise ValueError(f"inconsistent {config} replay with {flags}")
    l1 = result["levels"]["l1d"]
    return {"events": events, "traceCompleteness": trace, "estimatedCycles": result["summary"]["estimatedCycles"],
            "toolSha256": hashes,
            "l1DataMisses": l1["misses"], "l1DataAccesses": l1["hits"] + l1["misses"],
            "branchMispredictions": result["execution"]["branchPrediction"]["mispredictions"]}


def collect(family, compiler, runs, directory):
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
            if platform.system() == "Darwin":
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
    args = parser.parse_args()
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
    with tempfile.TemporaryDirectory() as tmp:
        print(json.dumps({
            "kind": "local-workload-observations", "calibrationEligible": False,
            "capturedAt": datetime.now(timezone.utc).isoformat(),
            "host": {"cpu": cpu, "arch": platform.machine(), "os": platform.system(), "release": platform.release()},
            "compiler": version, "optLevel": "-O2", "runs": args.runs,
            "scope": "One warmup, alternating whole-process wall times including launch. "
                     "macOS time -l counters use separate invocations. No hardware cache or branch miss claims.",
            "workloads": {name: collect(name, compiler, args.runs, Path(tmp)) for name in CASES},
        }, indent=2))


if __name__ == "__main__":
    main()
