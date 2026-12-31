"""Positive replay contracts for hierarchy policy, historical samples and traffic."""
import json
from pathlib import Path
import subprocess
import sys

sim = Path(sys.argv[1] if len(sys.argv) > 1 else "backend/cache-simulator/build/cache-sim")
load = "L 0x0 4 a.c:1 T1\n"
trace = load + "L 0x4000 4 a.c:1 T1\nL 0x8000 4 a.c:1 T1\n" + load


def replay(*args, config="custom", text=trace, error=False, prefetch="none"):
    proc = subprocess.run([sim, "--json", "--config", config, "--prefetch", prefetch, *args],
                          input=text, capture_output=True, text=True, timeout=10)
    if error:
        assert proc.returncode == 2 and not proc.stdout and proc.stderr.startswith("Error: "), proc
        assert error in proc.stderr, proc.stderr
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
        assert report["profile"]["details"]["cache"]["inclusion"] == "inclusive"
        assert report["victimCache"]["hits"] == 1 and report["victimCache"]["misses"] == 3
replay("--l3-size", "1025", error="whole KiB")
replay("--placement", "exclusive", "--victim-lines", "4", error="Victim cache requires nine")
replay("--cores", "2", "--placement", "nine", error="single-core")
replay("--l3-size", "0")
replay("--placement", "nine", text=load + load.replace("T1", "T2"), error="single-thread trace")

# Tail instructions contribute to the total, outside the final demand window.
for n in (15, 16, 17, 512, 1024, 4096, 4097):
    tail = replay(config="educational", text=load * n + "I 0x1000 4 a.c:2 T1\n" * 64)
    evidence = tail["subsystems"]["cacheEvidence"]
    assert evidence["trailingCycles"] > 0
    assert evidence["windows"][-1]["endCycles"] + evidence["trailingCycles"] == tail["summary"]["estimatedCycles"]

# Prefetches after a completed interval may evict the line but cannot rewrite history.
for n in (15, 16, 17, 512, 1024, 4096, 4097):
    tail = replay(config="educational", text=load * n + "P1 0x200 4 a.c:2 T1\nP1 0x400 4 a.c:2 T1\n")
    assert tail["subsystems"]["cacheEvidence"]["windows"][-1]["resident"][0] & 1

stores = "S 0x0 4 a.c:1 T1\nS 0x400 4 a.c:2 T1\n" * 4
l1 = ("--l1-size", "1024", "--l1-assoc", "1")
whole = replay(*l1, text=stores)["levels"]
assert whole["l1d"]["writebacks"] == 7
assert replay(*l1, "--cache-segments", "--segment-size", "2", text=stores)["levels"] == whole

for step in (64, 1024):
    abc = "".join(f"L 0x{i*step:x} 4 a.c:1 T1\n" for i in range(3)) * 2
    whole = replay(*l1, text=abc)["levels"]
    assert whole["l1d"]["compulsory"] == 3
    assert whole["l1d"]["conflict"] == (3 if step == 1024 else 0)
    assert replay(*l1, "--cache-segments", "--segment-size", "1", text=abc)["levels"] == whole

dirty = "L0 S400 L40 L80 L0 L400 L40 L80 L0".split()
capacity = ["L0", "L400"] * 2 + [f"L{a:x}" for a in range(64, 1024, 64)] + ["L0", "L400"] * 2
for operations in (dirty, capacity):
    text = "".join(f"{op[0]} 0x{op[1:]} 4 a.c:1 T1\n" for op in operations)
    whole = replay(*l1, text=text)["levels"]
    assert replay(*l1, "--cache-segments", "--segment-size", "1", text=text)["levels"] == whole
    if operations is dirty:
        assert whole["l1d"]["writebacks"] == 1
    else:
        assert whole["l1d"]["conflict"] == 2 and whole["l1d"]["capacity"] == 4

for opcode in ("V", "U", "A", "X", "C", "Z", "M 0x100", "O 0x100", "P1"):
    text = load * 4 + (opcode + load[1:]) * 4 + load * 4
    whole = replay(*l1, text=text)
    cached = replay(*l1, "--cache-segments", "--segment-size", "1", text=text)
    assert cached["advancedStats"] == whole["advancedStats"], opcode
    assert cached["levels"] == whole["levels"], opcode

# The split load has both an unpriced dirty peer fill and a DRAM fill.
direct = ("--l2-size", "1024", "--l3-size", "1024", "--l2-assoc", "1", "--l3-assoc", "1")
peer = replay(*direct,
              text="S 0x1000 4 a.c:1 T1\nL 0x1400 4 a.c:2 T2\nL 0x103c 8 a.c:3 T2\n")
assert peer["coherence"]["peerFills"] == 1 and "timing" not in peer
assert peer["levels"]["l3"]["misses"] == 3
prefetched = replay(*direct, "--prefetch-degree", "1", prefetch="next",
                    text="S 0x1040 4 a.c:1 T1\nL 0x1440 4 a.c:2 T2\nL 0x1000 4 a.c:3 T2\n")
assert prefetched["coherence"]["peerFills"] == 1 and "timing" not in prefetched
assert prefetched["levels"]["l3"]["misses"] == 5
demand = replay(*direct, "--prefetch-degree", "16", prefetch="next",
                text="L 0xfc0 4 a.c:1 T1\nS 0x1000 4 a.c:2 T1\nL 0x1000 4 a.c:3 T2\n")
assert demand["levels"]["l2"]["hits"] == 1 and "timing" in demand
assert not demand["coherence"].get("peerFills")
header = ("# hardware-explorer-trace 2\n# capture intel-pin i686-pc-windows-msvc 32 1 2000000 false\n"
          f"# image 1 sha256:{'a' * 64} program.exe 0x400000 0x402000\n# site 1 1 0x1234\n")
for size, dram in ((4, 0), (8, 1)):
    raw = header + f"S 0x1000 4 a.c:1 T1\nL 0x1400 4 a.c:2 T2\nL 0x103c {size} a.c:3 T2 K1\n"
    site = replay(*direct, text=raw)["codeHotspots"][0]["metrics"]
    assert site["peerFills"] == 1 and site["memoryAccesses"] == dram
    assert site["estimatedMemoryStallCycles"] is None

for opcode, level in (("I", "l1i"), ("L", "l1d")):
    data = replay("--cache-segments", "--segment-size", "4", text=(opcode + load[1:]) * 64)
    cache = data["levels"][level]
    assert cache["hits"] + cache["misses"] == 64 and "timing" not in data
transfers = ("S 0x1000 4 a.c:1 T1\nS 0x1400 4 a.c:2 T2\n"
             "S 0x1000 4 a.c:1 T2\nS 0x1400 4 a.c:2 T1\n") * 4
for mode in ((), ("--cache-segments", "--segment-size", "4")):
    result = replay(*direct, *mode, text=transfers)
    assert result["coherence"]["peerFills"] == 14 and "timing" not in result
    for level in ("l2", "l3"):
        assert result["levels"][level]["writebacks"] == 0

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
replay("--timeline-cycles", "1000", text=load, error="instruction counts")
replay("--timeline-cycles", "1000", "--cache-segments", error="single-core")
timed = ("I 0x8 16 a.c:2 T1\n" + load) * 2000
by_cycle = replay("--timeline-cycles", "20", text=timed)
sample = by_cycle["subsystems"]["cacheEvidence"]
assert by_cycle["levels"] == replay(text=timed)["levels"]
assert sample["intervalTargetCycles"] > 20 and len(sample["windows"]) <= 32
assert sum(w["accesses"] for w in sample["windows"]) == 2000
assert sum(w["misses"] for w in sample["windows"]) == 1
for w in sample["windows"][:-1]:
    assert w["endCycles"] > 0 and w["accesses"] > 0
distinct = "".join(f"L {64*i:#x} 4 a.c:{i+1} T1\n" for i in range(24))
# A hit on the first sampled address from a site outside the miss ranking.
last = replay(text=distinct + "L 0x0 4 a.c:25 T1\n" * 489)["subsystems"]["cacheEvidence"]
assert len(last["lines"]) == 24
assert last["touchSources"][last["windows"][-1]["lastSource"][0]]["line"] == 25
write = "S 0x0 4 b.c:3 T1\n"
sampled = replay(text=load * 16 + write * 16 + load * 481)["subsystems"]["cacheEvidence"]
boundary = sampled["windows"][0]
assert boundary["dirtyL1"] & 1
assert sampled["touchSources"][boundary["lastSource"][0]]["line"] == 3
assert sampled["touchSources"][sampled["windows"][1]["lastSource"][0]]["line"] == 1
for w in windows:
    assert [sum(1 << i for i, way in enumerate(ways) if way >= 0) for ways in w["ways"]] == w["resident"]
strided = "".join(f"L {i * 128:#x} 4 a.c:1 T1\n" for i in range(1001))
assert replay(text=strided)["subsystems"]["cacheEvidence"]["lines"][0]["recentTransitions"] == [0, 0, 0, 998, 1]
phase = "".join(f"L {i * 64:#x} 4 a.c:1 T1\n" for i in range(1001)) + load * 1000
line = replay(text=phase)["subsystems"]["cacheEvidence"]["lines"][0]
assert line["recentTransitions"] == [999, 0, 0, 0, 0] and line["transitions"][1] == 1000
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
