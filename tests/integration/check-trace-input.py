"""Black-box checks for the simulator's buffered stdin and JSON writers."""
import json
import subprocess
import sys

sim = sys.argv[1]
header = b"# hardware-explorer-trace 2\n"

# Inspect a prefix without losing the multicore mapping established later.
history = b"L 0x1000 4 a.c:1 T1\nL 0x1000 4 a.c:2 T2\nS 0x1000 4 a.c:3 T2\n"
complete = history + b"# hardware-explorer-end 3 3\n"
for boundary, expected in enumerate([["E"], ["S", "S"], ["M"]], 1):
    report = json.loads(subprocess.check_output([sim, "--json", "--config", "educational",
                                                 "--at-event", str(boundary)], input=complete))
    assert report["samplingCoverage"] == "unknown"
    assert report["threads"] == min(2, boundary)
    assert report["events"] == boundary and report["cores"] == 2
    assert report["replayBoundary"] == {"throughEvent": boundary, "inputEvents": 3}
    assert report["traceCompleteness"]["eventsObserved"] == 3
    states = [line["st"] for core in report["cacheState"]["l1d"] for line in core["lines"] if line["v"]]
    assert states == expected, states
verified = header + b"# capture clang-cl i686-pc-windows-msvc 32 1 2000000 false\n" + complete
assert json.loads(subprocess.check_output([sim, "--json", "--at-event", "1"],
                                          input=verified))["samplingCoverage"] == "unsampled"
for bad in (b"L bad record\n", b"B 0x1 2 a.c:1 T1\n", b"L 0x1 4 %ff.c:1 T1 E1\n"):
    trace = complete.replace(b"# hardware", bad + b"# hardware")
    rejected = subprocess.run([sim, "--json", "--at-event", "1"], input=trace, capture_output=True)
    assert rejected.returncode == 2 and not rejected.stdout
encoded = complete.replace(b"a.c:", b"%ce%b1.c:").replace(b" T1\n", b" T1 E1\n")
json.loads(subprocess.check_output([sim, "--json", "--at-event", "1"], input=encoded))
for length in (17000, 66000):
    oversized = b"x" * length + b"\n" + complete
    rejected = subprocess.run([sim, "--json", "--at-event", "1"], input=oversized, capture_output=True)
    assert rejected.returncode == 2 and not rejected.stdout
for trace, flags in [(history, ["1"]), (complete, ["4"]), (complete + b"# hardware-explorer-end 3 3\n", ["1"]), (complete, ["2", "--stream"]),
                     (complete.replace(b"3 3", b"3 4"), ["1"])]:
    rejected = subprocess.run([sim, "--json", "--at-event", *flags], input=trace, capture_output=True)
    assert rejected.returncode == 2 and not rejected.stdout, rejected


# A producer may wait on the reader before it sends more bytes or closes.
with subprocess.Popen([sim, "--json"], stdin=subprocess.PIPE, stderr=subprocess.PIPE) as proc:
    try:
        proc.stdin.write(header + b"L 0x1000 0 a.c:1 T1\n")
        proc.stdin.flush()
        assert proc.wait(timeout=5) == 2
        assert b"trace line 2" in proc.stderr.read()
    finally:
        if proc.poll() is None:
            proc.kill()

# Cross several 64 KiB blocks, including a partial final line and a partial batch.
records = b"X 0x1000 4 a.c:1 T1\nO 0x1000 0x2000 16 a.c:2 T1\n" * 3001
for flags in (["--json"], ["--json", "--cores", "2"], ["--stream"]):
    output = subprocess.check_output([sim, *flags], input=header + records.rstrip())
    if flags == ["--stream"]:
        frames = [json.loads(line) for line in output.splitlines()]
        assert frames[-2]["events"] == 6002
        assert frames[-1]["type"] == "complete"
        result = frames[-1]
    else:
        result = json.loads(output)
    assert result["events"] == 6002
    assert result["advancedStats"]["atomic"]["rmw"] == 3001
    assert result["advancedStats"]["memoryIntrinsics"]["memmoveCount"] == 3001
for flags in (["--json"], ["--stream"]):
    def simulate(trace, profile):
        data = subprocess.check_output([sim, *flags, "--config", profile], input=trace)
        return json.loads(data.splitlines()[-1] if flags == ["--stream"] else data)

    for kind in (b"B", b"I"):
        trace = b"".join(kind + b" 0x1 1 a.c:1 T%d\n" % thread for thread in (1, 2))
        result = simulate(trace, "educational")
        assert result["events"] == 2 and result["levels"]["l2"]["misses"] == 0
    result = simulate(b"L 0x0 4 a.c:1 T1\nL 0x1000 4 a.c:2 T2\n", "embedded")
    assert result["cacheConfig"]["l3"]["sizeKB"] == 0
    assert result["timing"]["breakdown"]["memoryCycles"] == 2 * result["timing"]["latencyConfig"]["memory"]
    timing = result["timing"]
    assert timing["breakdown"]["tlbMissCycles"] == result["tlb"]["dtlb"]["misses"] * timing["latencyConfig"]["tlbMissPenalty"]
    assert timing["totalCycles"] == sum(timing["breakdown"].values())
    sharing = simulate(b"S 0x1000 4 a.c:1 T1\nS 0x1004 4 a.c:2 T2\n", "educational")
    report = sharing["falseSharing"][0]
    assert (report["accesses"] if flags == ["--stream"] else report["accessCount"]) == 2
    repeated = simulate(b"S 0x1000 4 a.c:1 T1\n" * 65 + b"S 0x1004 4 a.c:2 T2\n", "educational")
    report = repeated["falseSharing"][0]
    if flags == ["--stream"]:
        assert report["accesses"] == 66
    else:
        assert report["accessCount"] == 66
        assert {a["threadId"]: a["count"] for a in report["accesses"]} == {1: 65, 2: 1}
    after_scan = simulate(b"Z 0x0 4194304 init.c:1 T1\nS 0x400000 4 a.c:2 T1\nS 0x400004 4 a.c:3 T2\n", "educational")
    assert after_scan["coherence"]["falseSharingLimited"]
    assert after_scan["coherence"]["falseSharingEvents"] == 1
# Unaligned source and destination ranges must keep their own addresses and direction.
frames = subprocess.check_output([sim, "--stream", "--config", "educational"],
    input=b"M 0x103f 0x207e 8 a.c:7 T1\n").splitlines()
timeline = json.loads(frames[1])["timeline"]
assert [(e["i"], e["t"], e["a"]) for e in timeline] == [
    (1, "R", 0x207e), (1, "R", 0x2080), (1, "W", 0x103f), (1, "W", 0x1040)]
print("Trace pipe, batch boundary and advanced counter checks passed")
