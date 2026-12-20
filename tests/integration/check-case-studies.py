"""Check the trusted, standalone locality kernels and print paired simulator counts."""
import json
from pathlib import Path
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[2]
CLI = ROOT / "backend/scripts/cache-explore"


def measure(name, layout, expected, binary):
    source = ROOT / f"examples/case-studies/{name}.c"
    flags = ["-D", "LOCAL_LAYOUT=1"] if layout == "local" else []
    subprocess.run(["clang", "-O1", "-pthread", *flags, source, "-o", binary],
                   check=True, timeout=30)
    stdout = subprocess.check_output([binary], timeout=10)
    if stdout.strip() != str(expected).encode():
        raise ValueError(f"{name}/{layout}: checksum mismatch")
    reference = binary.with_suffix(".stdout")
    reference.write_bytes(stdout)
    result = json.loads(subprocess.check_output([
        CLI, source, "-O1", "--config", "educational", "--json", "--sample", "1",
        "--check-stdout", reference, *flags,
    ], timeout=60))
    end = result["traceCompleteness"]
    events = result["events"]
    fidelity = result["provenance"]["fidelity"]
    if (not end["endMarker"] or end["limitReached"] or end.get("countMismatch")
            or not events or events != end["eventsObserved"] or events != end["eventsEmitted"]
            or fidelity["trace"] != "full" or fidelity["sampleRate"] != 1 or fidelity.get("cacheSegments")):
        raise ValueError(f"{name}/{layout}: incomplete or sampled trace")
    levels = result["levels"]
    l1 = levels.get("l1d") or levels["l1"]
    counts = {"events": events, "l1Misses": l1["misses"], "l3Misses": levels["l3"]["misses"]}
    if name == "join":
        coherence = result["coherence"]
        if result["threads"] != 3 or result["cores"] != 3 or coherence.get("falseSharingLimited"):
            raise ValueError("join requires complete multicore coherence analysis")
        counts["falseSharingEvents"] = coherence["falseSharingEvents"]
    return counts


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as directory:
        binary = Path(directory) / "kernel"
        for name, checksum in (("bvh", 524800), ("particles", 1048336), ("join", 8192)):
            pair = {layout: measure(name, layout, checksum, binary) for layout in ("original", "local")}
            metric = {"bvh": "l3Misses", "particles": "l1Misses"}.get(name)
            if metric and pair["local"][metric] >= pair["original"][metric]:
                raise ValueError(f"{name}: expected fewer {metric} with local layout")
            print(json.dumps({"name": name, "checksum": checksum, **pair}))
