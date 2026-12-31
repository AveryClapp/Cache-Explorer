"""Check the trusted, standalone locality kernels and print paired simulator counts."""
import json
from statistics import median
import sys
import time
from pathlib import Path
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[2]
CLI = ROOT / "backend/scripts/cache-explore"
sys.path.insert(0, str(CLI.parent))
from trace_evidence import full_trace, selected_clang, trace_environment

CLANG = selected_clang()


def measure(name, layout, expected, binary):
    source = ROOT / f"examples/case-studies/{name}.c"
    flags = ["-D", "LOCAL_LAYOUT=1"] if layout == "local" else []
    opt, config = "-O1", "educational"
    if name == "blur":
        source = ROOT / "examples/image_blur.c"
        flags = [] if layout == "local" else ["-D", "RUN_COLUMN_MAJOR=1"]
        opt, config = "-O2", "intel"
    subprocess.run([CLANG, opt, "-pthread", *flags, source, "-o", binary],
                   check=True, timeout=30)
    stdout = subprocess.check_output([binary], timeout=10)
    if stdout.strip() != str(expected).encode():
        raise ValueError(f"{name}/{layout}: checksum mismatch")
    reference = binary.with_suffix(".stdout")
    reference.write_bytes(stdout)
    result = json.loads(subprocess.check_output([
        CLI, source, opt, "--config", config, "--json", "--sample", "1",
        "--check-stdout", reference, *flags,
    ], timeout=60, env=dict(trace_environment(), HARDWARE_EXPLORER_CC=CLANG)))
    compiler = result["provenance"]["toolchain"]["compiler"]
    if compiler["optLevel"] != opt or not Path(compiler["path"]).samefile(CLANG):
        raise ValueError(f"{name}/{layout}: compiler mismatch")
    if not full_trace(result):
        raise ValueError(f"{name}/{layout}: incomplete or sampled trace")
    levels = result["levels"]
    l1 = levels.get("l1d") or levels["l1"]
    counts = {"events": result["events"], "l1Misses": l1["misses"], "l3Misses": levels["l3"]["misses"]}
    if name == "join":
        coherence = result["coherence"]
        if result["threads"] != 3 or result["cores"] != 3 or coherence.get("falseSharingLimited"):
            raise ValueError("join requires complete multicore coherence analysis")
        counts["falseSharingEvents"] = coherence["falseSharingEvents"]
    return counts


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as directory:
        layouts = ("original", "local")
        for name, checksum in (("bvh", 524800), ("particles", 1048336), ("join", 8192), ("blur", "Checksum: 33160856")):
            pair = {key: measure(name, key, checksum, Path(directory) / key) for key in layouts}
            for trial in range(7):
                for key in (layouts if trial % 2 == 0 else reversed(layouts)):
                    start = time.perf_counter_ns()
                    output = subprocess.check_output([Path(directory) / key], timeout=10)
                    elapsed = time.perf_counter_ns() - start
                    if output.strip() != str(checksum).encode():
                        raise ValueError(f"{name}/{key}: checksum changed during timing")
                    pair[key].setdefault("processWallNs", []).append(elapsed)
            for result in pair.values():
                result["medianProcessWallNs"] = median(result["processWallNs"])
            metric = {"bvh": "l3Misses", "particles": "l1Misses", "blur": "l1Misses"}.get(name)
            if metric and pair["local"][metric] >= pair["original"][metric]:
                raise ValueError(f"{name}: expected fewer {metric} with local layout")
            print(json.dumps({"name": name, "checksum": checksum, **pair}))
