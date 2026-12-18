"""Black-box checks for the simulator's buffered stdin and JSON writers."""
import json
import subprocess
import sys

sim = sys.argv[1]
header = b"# hardware-explorer-trace 2\n"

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
print("Trace pipe, batch boundary and advanced counter checks passed")
