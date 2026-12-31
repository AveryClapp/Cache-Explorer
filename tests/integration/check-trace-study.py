"""Offline scenario contract. Build the hardware-explorer-study target first."""
import json
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
import sys

exe = Path(sys.argv[1]) if len(sys.argv) > 1 else Path("backend/cache-simulator/build/hardware-explorer-study")


def study(text, *args, error=False):
    p = subprocess.run([exe, *args], input=text, capture_output=True, text=True)
    if error:
        assert p.returncode == 2 and not p.stdout, p
        return
    assert p.returncode == 0, p.stderr
    return json.loads(p.stdout)


trace = """S 0x1000 32 a.c:1 T2
S 0x1020 32 a.c:1 T2
P1 0x2000 64 a.c:1 T3
L 0x1000 8 a.c:1 T3
L 0x2000 8 a.c:1 T3
"""
result = study(trace, "--layout", "P,E", "--combine-stores", "4", "--speculative-prefetches", "--remote", "333")
a, b = result["cores"]
assert result["threads"] == [{"id": 2, "core": 0, "initialCore": 0}, {"id": 3, "core": 1, "initialCore": 1}]
assert (a["fullLines"], a["mergedFragments"], a["flushes"]) == (1, 1, 1)
assert (b["useful"], b["remoteFills"], b["summedServiceCycles"]) == (1, 1, 333)
assert result["sockets"][0] == {"localBytes": 64, "crossSocketBytes": 64}
normal = study(trace, "--layout", "PP")
assert normal["cores"][1]["remoteFills"] == normal["cores"][1]["useful"] == 0
assert normal["cores"][0]["storeFragments"] == 0
cross = study("S 0x103f 4 a.c:1 T1\n", "--combine-stores", "1")
assert cross["cores"][0]["flushes"] == 2
# Both lines in an overlapping move are fetched before the destination stores.
operands = "O 0x103f 0x103e 4 a.c:1 T1\nV 0x103f 4 a.c:2 T1\nX 0x1040 4 a.c:3 T1\n"
row = study(operands, "--combine-stores", "2")["cores"][0]
assert (row["accesses"], row["loadFillBytes"], row["storeFillBytes"], row["storeFragments"]) == (7, 128, 0, 2)
evict = "".join(f"P1 {i * 4096:#x} 64 a.c:1 T1\n" for i in range(10))
c = study(evict, "--speculative-prefetches")["cores"][0]
assert c["unused"] > 0 and c["unused"] + c["pending"] == c["speculativeFills"]
study(trace, "--layout", "PP,,EE", error=True)
study(trace, "--combine-stores", "9", error=True)
study(trace+"# hardware-explorer-end 5 9\n", error=True)
with_hint = "P1 0x103f 64 p.c:1 T4\n" + trace
baseline = study(with_hint)
scenario = study(with_hint, "--speculative-prefetches")
assert baseline["softwarePrefetchPolicy"] == "ignored" and not baseline["completeTrailer"]
assert scenario["softwarePrefetchPolicy"] == "speculative fills"
for invalid in ("5", "5 4", "5 5 extra", "bad", "5 5\x00"):
    study(trace + "# hardware-explorer-end " + invalid + "\n", error=True)
assert scenario["threads"] == baseline["threads"]
assert scenario["cores"][0]["speculativeFills"] == 1
for op in ("L", "S"):
    separated = study(f"S 0x1000 32 a.c:1 T1\n{op} 0x1000 4 a.c:2 T2\nS 0x1020 32 a.c:1 T1\n", "--combine-stores", "4")
    assert separated["cores"][0]["fullLines"] == 0 and separated["cores"][0]["flushes"] == 2
study("C 0x1000 8 a.c:1 T1\n", error=True)
study(trace, "--p-pj", "9", error=True)
closed = trace + "# hardware-explorer-end 5 5\n"
legacy = study(closed, "--elapsed-ns", "128", "--p-pj", "9", "--e-pj", "3")
assert legacy["completeTrailer"] and legacy["samplingCoverage"] == "unknown"
assert "demandGBps" not in legacy["sockets"][0] and "accessPowerMw" not in legacy["coreTypes"][0]
header = "# hardware-explorer-trace 2\n# capture clang-cl i686-pc-windows-msvc 32 1 2000000 false\n"
study(header.replace("32 1 ", "32 4 ") + closed, error=True)
assert "demandGBps" not in study(header + trace, "--elapsed-ns", "128")["sockets"][0]
costed = study(header + closed, "--layout", "P,E", "--p-pj", "9", "--e-pj", "3", "--elapsed-ns", "128")
assert costed["samplingCoverage"] == "unsampled"
assert costed["sockets"][0]["demandGBps"] == 1
assert [c["accessEnergyPj"] for c in costed["coreTypes"]] == [18, 6]
assert costed["coreTypes"][0]["accessPowerMw"] == 18/128
assert "accessPowerMw" not in normal["coreTypes"][0]
assert a["coalescingFraction"] == 0.5 and a["estimatedTransferBytesSaved"] == 64
assert "coalescingFraction" not in b and "estimatedTransferBytesSaved" not in b
assert cross["cores"][0]["estimatedTransferBytesSaved"] == 0

# A full line needs a single transfer only when both stores can be combined.
first = "S 0x1000 32 a.c:1 T1\n"
last = "S 0x1020 32 a.c:1 T1\n"


def buffered(events):
    return study(events, "--layout", "P", "--combine-stores", "1")["cores"][0]


for intervening in ("A 0x2000 8 a.c:1 T1\n", "X 0x2000 8 a.c:1 T1\n",
                    "S 0x2000 8 a.c:1 T1\n", "S 0x1000 4 a.c:1 T2\n"):
    row = buffered(first + intervening + last)
    assert row["fullLines"] == 0 and row["mergedFragments"] == 0
overlap = buffered(first * 2 + last)
assert overlap["fullLines"] == 1 and overlap["flushes"] == 1
assert overlap["estimatedTransferBytesSaved"] == 128

one_page = "L 0x1000 8 a.c:1 T2\n"
assert study(one_page, "--layout", "P,E")["sockets"][0]["localBytes"] == 64
remote = study(one_page, "--layout", "P,E", "--interleave", "--remote", "414")
assert remote["pagePolicy"] == "interleaved" and result["pagePolicy"] == "first-touch"
assert remote["sockets"][1]["crossSocketBytes"] == 64
assert remote["cores"][0]["summedServiceCycles"] == 414
too_many = "".join(f"L {page*4096:#x} 4 a.c:1 T1\n" for page in range(262145))
study(too_many, error=True)
study(too_many, "--interleave", error=True)
assert b["savedDemandMisses"] == 1
swapped = study(trace, "--layout", "P,E", "--pin", "2:1", "--pin", "3:0", "--interleave")
assert swapped["pagePolicy"] == "interleaved"
assert swapped["threads"] == [{"id": 2, "core": 1, "initialCore": 1}, {"id": 3, "core": 0, "initialCore": 0}]
assert swapped["sockets"][1]["crossSocketBytes"] == 64
for pin in ("2:2", "2:-1", "99:1", "2", "2:1:0"):
    study(trace, "--layout", "PE", "--pin", pin, error=True)
study(trace, "--pin", "2:0", "--pin", "2:1", error=True)
demand = "L 0x0 4 a.c:1 T1\n"
pollution = study(demand + evict + demand, "--layout", "P", "--speculative-prefetches")
assert pollution["cores"][0]["addedDemandMisses"] == 1
sweep = "".join(f"L {i*2048:#x} 8 a.c:1 T2\n" for i in range(9)) + demand.replace("T1","T2")
for size, misses in ((16, 10), (32, 9)):
    run = study(sweep, "--layout", "PE", "--pin", "2:1", "--e-l1-kib", str(size))
    assert run["cores"][1]["l1KiB"] == size and run["cores"][1]["misses"] == misses
study(trace, "--p-l1-kib", "7", error=True)
candidate = "P1 0x0 64 a.c:1 T1\n"
study(candidate + demand, "--wrong-path-prefetches", error=True)
study("B 0x80 2 a.c:1 T1\n" + candidate + demand, "--wrong-path-prefetches", error=True)
for taken in (0, 1):
    branch = f"B 0x80 {taken} a.c:1 T1\n"
    row = study(branch + candidate + demand, "--wrong-path-prefetches")["cores"][0]
    assert row["savedDemandMisses"] == taken and row["misses"] == 1 - taken
move = study(one_page * 3, "--layout", "P,E", "--move", "2:1")
later = study(one_page * 3, "--layout", "P,E", "--move", "3:1")
assert later["threads"] == move["threads"] == [dict(id=2, initialCore=0, core=1)]
assert move["migrationHistory"] == [dict(event=2, thread=2, core=1)]
assert later["migrationHistory"] == [dict(event=3, thread=2, core=1)]
branches = "".join(f"B 0x80 1 a.c:1 T{i}\n" for i in range(1, 65537))
study(branches + one_page, "--wrong-path-prefetches")
study(branches + one_page.replace("T2", "T65537"), "--wrong-path-prefetches", error=True)
assert move["migrations"] == 1 and move["cores"][1]["remoteFills"] == 1
assert [c["accesses"] for c in move["cores"]] == [1, 2]
for invalid in ("0:1", "1:1", "2:0", "2:2", "4:1"):
    study(one_page * 3, "--layout", "PE", "--move", invalid, error=True)
path = (branch + candidate + candidate.replace("0x0", "0x40") + demand) * 2
bounded = study(path, "--wrong-path-prefetches", "--window", "1", "--predictor", "static-not-taken")
assert bounded["mispredictions"] == 2 and bounded["cores"][0]["speculativeBytes"] == 64
assert study(path, "--wrong-path-prefetches")["mispredictions"] == 1
assert study(path, "--wrong-path-prefetches", "--predictor", "gshare")["mispredictions"] == 2
dirty = study(demand.replace("L", "S") + evict, "--speculative-prefetches")["cores"][0]
assert dirty["dirtyEvictionBytes"] == dirty["storeFillBytes"] == 64 and not dirty["loadFillBytes"]
assert "transferGBps" not in dirty
assert costed["cores"][0]["peerWritebackBytes"] == 64
assert costed["cores"][0]["transferGBps"] == 1
switched = study(demand.replace("0x0", "0x80") + branch + candidate + demand,
                 "--wrong-path-prefetches", "--layout", "PE", "--move", "3:1")
assert switched["cores"][1]["misses"] == 1 and not switched["cores"][1]["speculativeFills"]
peer = study(demand.replace("L", "S") + demand.replace("T1", "T2") + evict,
             "--layout", "PE", "--speculative-prefetches")["cores"][0]
assert peer["peerWritebackBytes"] == 64 and not peer["dirtyEvictionBytes"]
assert study(trace, "--layout", "EP", "--scheduler", "performance")["threads"][0]["core"] == 1
assert study(trace, "--layout", "PE", "--scheduler", "efficiency")["threads"][0]["core"] == 1
assert study(trace, "--pin", "2:1", "--layout", "EP", "--scheduler", "performance")["threads"][1]["core"] == 0
study(trace, "--scheduler", "bad", error=True)
study(trace, "--peak-mbps", "100", error=True)
opts = ("--elapsed-ns", "128", "--peak-mbps", "2000")
traffic = study(header + closed, *opts)["traffic"]
assert traffic == dict(readBytes=192, writeBytes=64, readWriteRatio=3, transferGBps=2, peakGBps=2, utilization=1)
assert "utilization" not in study(closed, *opts)["traffic"]
infer = ("--learn-wrong-path", "--predictor", "static-not-taken")
cold = "B 0x80 1 a.c:1 T1\nL 0x0 4 a.c:2 T1\n"
assert study(cold, *infer)["inferredCandidates"] == 0
history = "B 0x80 0 a.c:1 T1\nL 0x0 4 a.c:2 T1\n"
history += "".join(f"L {4096*i:#x} 4 a.c:2 T1\n" for i in range(1, 9))
assert study(history.replace("L ", "A ") + cold, *infer)["inferredCandidates"] == 0
learned = study(history + cold, *infer)
assert learned["inferredCandidates"] == learned["cores"][0]["savedDemandMisses"] == 1
assert study(history + cold.replace("T1", "T2"), *infer)["inferredCandidates"] == 0
study(trace, *infer, error=True)
empty = "L 0x0 0 a.c:2 T4\n"
assert study(empty + trace, "--layout", "P,E") == study(trace, "--layout", "P,E")
assert study(history.replace("0x0 4", "0x0 0") + cold, *infer)["inferredCandidates"] == 1
assert study(history.splitlines(True)[0] + empty.replace("T4", "T1") + cold, *infer)["inferredCandidates"] == 0
for cap in (0, 4, 5, 6):
    study(header.replace("2000000", str(cap)) + closed, *opts, error=cap == 4)
burst = "".join(f"L {64*i:#x} 8 a.c:1 T1\n" for i in range(100))
for ns in (6399999, 6400000, 6400001):
    t = study(header + burst + "# hardware-explorer-end 100 100\n", "--elapsed-ns", str(ns), "--peak-mbps", "1")
    ratio = t["traffic"]["utilization"]
    assert (ratio > 1) == (ns < 6400000) and (ratio < 1) == (ns > 6400000)
for n in (1, 8, 32):
    assert study(burst, "--layout", "P"*n)["cores"][0] == study(burst, "--layout", "P")["cores"][0]
normalizer = exe.with_name("hardware-explorer-normalize-pin" + exe.suffix)
if normalizer.exists():
    with TemporaryDirectory() as temp:
        raw, dest = Path(temp) / "pin", Path(temp) / "trace"
        digest = "a" * 64
        for sample, limit in [(1, 100), (1, 1), (2, 100)]:
            raw.write_text(f"# hardware-explorer-pin-raw 1 32 {sample} {limit}\n"
                           f"# image 1 {digest} 612e657865 0x1000 0x2000 1\n"
                           "L 0x3000 4 T1 C0x1001 I1\n# end 1 0 0\n")
            subprocess.run([normalizer, raw, dest, digest], check=True)
            text = dest.read_text()
            if sample == 1 and limit > 1:
                assert study(text, *opts)["traffic"]["utilization"] == .25
            else:
                assert "hardware-explorer-end" not in text
                study(text, *opts, error=True)
assert study(history + cold, *infer, "--window", "3")["inferredCandidates"] == 3
assert study(history + history.replace("L ", "A ") + cold, *infer)["inferredCandidates"] == 0
study(history, *infer, "--window", "33", error=True)
hybrid = study(history + cold, "--hybrid", "--p-l1-kib", "1")
assert [c["l2KiB"] for c in hybrid["cores"]] == [1280, 2048]
assert hybrid["cores"][0]["l2Hits"] == 1 and hybrid["traffic"]["readBytes"] == 9 * 64
peer = demand.replace("T1", "T2")
shared = study(demand + peer + demand.replace("L ", "S ") + peer, "--hybrid")
assert shared["cores"][1]["l3Hits"] == 2 and shared["cores"][1]["l2Hits"] == 0
assert sum(c["memoryReadBytes"] for c in shared["cores"]) == shared["traffic"]["readBytes"] == 64
assert sum(c["memoryWriteBytes"] for c in shared["cores"]) == shared["traffic"]["writeBytes"] == 64
peer_store = peer.replace("L ", "S ")
evicted = study(history + peer_store + demand, "--hybrid", "--p-l1-kib", "1")
assert evicted["cores"][0]["l3Hits"] == 1 and evicted["cores"][0]["l2Hits"] == 0
assert evicted["cores"][1]["peerWritebackBytes"] == 64
unused = study(candidate + peer_store, "--hybrid", "--speculative-prefetches")
assert unused["cores"][0]["unused"] == 1
for invalid in [("--hybrid", "--layout", "P,E"), ("--hybrid", "--l3-kib", "1280"), ("--e-l2-kib", "64")]:
    study(demand, *invalid, error=True)
pair = demand * 2 + "# hardware-explorer-end 2 2\n"
points = ("--time-point", "1:32", "--time-point", "2:128")
timed = study(header + pair, *opts, *points)
assert [i["transferGBps"] for i in timed["trafficIntervals"]] == [2, 0]
assert timed["above80TimeFraction"] == .25 and timed["peakIntervalGBps"] == 2
assert timed["bandwidthPressure"] == "below-threshold"
equal = header + "".join(burst.splitlines(True)[:41]) + "# hardware-explorer-end 41 41\n"
for peak, fraction in [(5247, 1), (5248, 0), (5249, 0)]:
    boundary = study(equal, "--time-point", "41:625", "--peak-mbps", str(peak))
    assert boundary["above80TimeFraction"] == fraction
    assert boundary["bandwidthPressure"] == ("sustained" if fraction else "below-threshold")
for final in ("1:128", "2:32", "2:127", "3:128", "2"):
    study(header + pair, *opts, *points[:-1], final, error=True)
for incomplete in (pair, header + demand * 2):
    study(incomplete, *opts, *points, error=True)
print("Trace study checks passed")
