"""Positive replay contracts for hierarchy policy, historical samples and traffic."""
import json
from pathlib import Path
import subprocess
import sys

sim = Path(sys.argv[1] if len(sys.argv) > 1 else "backend/cache-simulator/build/cache-sim")
load = "L 0x0 4 a.c:1 T1\n"
trace = load + "L 0x4000 4 a.c:1 T1\nL 0x8000 4 a.c:1 T1\n" + load


def replay(*args, config="custom", text=trace, error=False):
    proc = subprocess.run([sim, "--json", "--config", config, "--prefetch", "none", *args],
                          input=text, capture_output=True, text=True, timeout=10)
    if error:
        assert proc.returncode and not proc.stdout, proc.stdout[:64]
        return
    assert proc.returncode == 0, proc.stderr
    return json.loads(proc.stdout)


nine = "non-inclusive-non-exclusive"
for mode in ("inclusive", "exclusive", "nine"):
    report = replay("--placement", mode)
    assert report["profile"]["details"]["cache"]["effectiveInclusion"] == (nine if mode == "nine" else mode)
for cpu in ("amd", "zen3"):
    assert replay(config=cpu)["profile"]["details"]["cache"]["effectiveInclusion"] == "exclusive"
for cpu in ("rpi4", "graviton3"):
    baseline = replay("--placement", "nine", config=cpu)
    assert baseline["profile"]["details"]["cache"]["effectiveInclusion"] == nine
    report = replay("--victim-lines", "4", config=cpu)
    assert report["cacheConfig"] == baseline["cacheConfig"]
    assert not baseline.get("victimCache", {}).get("hits")
    assert report["profile"]["details"]["cache"]["effectiveInclusion"] == nine
    if cpu == "rpi4":
        assert report["victimCache"]["hits"] == 1 and report["victimCache"]["misses"] == 3
for args in (("--l3-size", "1025"), ("--placement", "exclusive", "--victim-lines", "4"),
             ("--cores", "2", "--placement", "nine")):
    replay(*args, error=True)
replay("--l3-size", "0")
replay("--placement", "nine", text=load + load.replace("T1", "T2"), error=True)

# The first two full windows merge. The first line is resident at the
# merged boundary, absent after conflicting demands, then reloaded at EOF.
prefix = "I 0x80 4 a.c:1 T1\n" + load * 32
conflict = ("S 0x4000 4 a.c:2 T1\n" + "S 0x8000 4 a.c:3 T1\n") * 240
report = replay(config="educational", text=prefix + conflict + load)
memory = report["subsystems"]["memorySystem"]
assert (memory["loadFills"], memory["storeFills"]) == (1, 2)
assert memory["pressureWithoutDramStalls"] >= memory["bandwidthPressure"] > 0
evidence = report["subsystems"]["cacheEvidence"]
windows = evidence["windows"]
assert len(windows) == 17
assert [windows[i]["resident"][0] & 1 for i in (0, 1, -1)] == [1, 0, 1]
assert [w["endCycles"] for w in windows] == sorted(w["endCycles"] for w in windows)
assert sum(w["accesses"] for w in windows) == 513
assert sum(sum(row["intervalMisses"]) for row in evidence["lines"]) == sum(w["misses"] for w in windows)
assert "endCycles" not in replay(text=load)["subsystems"]["cacheEvidence"]["windows"][0]
late = load*16 + "L 0x40 4 a.c:2 T1\n"
sample = json.loads(subprocess.check_output([sim, "--config", "educational", "--json", "--prefetch", "next"],
                                           input=late, text=True))["subsystems"]["cacheEvidence"]
assert [len(w["resident"]) for w in sample["windows"]] == [1, 2]
assert sample["windows"][1]["resident"][1] & 1
print("Hierarchy and access history checks passed")
