"""Paired replay must match two independent batch runs, including under sanitizers."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile

root = Path(__file__).resolve().parents[2]
cli = root / "backend/scripts/cache-explore"
sim = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else root / "backend/cache-simulator/build/cache-sim"
a, b = b"L 0x1000 8 a.c:1 T1\n", b"S 0x2000 8 a.c:2 T1\n"
end = b"# hardware-explorer-end 2 2\n"

# A changed suffix must reproduce every field of two fresh simulations.
with tempfile.TemporaryDirectory() as tmp:
    original, edited = (Path(tmp) / name for name in ("before.trace", "after.trace"))
    options = ["--config", "educational", "--prefetch", "next"]

    def capture(records):
        return (b"# hardware-explorer-functions 1\n" + b"".join(records)
                + f"# hardware-explorer-end {len(records)} {len(records)}\n".encode())

    def compare(left, right, shared):
        original.write_bytes(capture(left))
        edited.write_bytes(capture(right))
        report = json.loads(subprocess.check_output([sim, "--json", "--incremental-pair", edited, *options],
                                                     input=original.read_bytes(), timeout=10))
        if shared == 2 and left == right and os.name != "nt":
            wrapped = subprocess.check_output([cli, "replay-pair", original, edited, *options], timeout=10,
                                               env=dict(os.environ, CACHE_EXPLORER_SIM=str(sim)))
            assert json.loads(wrapped) == report
        assert report["samplingCoverage"] == "unknown"
        assert report["sharedPrefixEvents"] == shared
        assert report["replayedEvents"] == len(left) + len(right) - shared
        for path, key in [(original, "baseline"), (edited, "edited")]:
            expected = json.loads(subprocess.check_output(
                [sim, "--json", "--expect-trace-end", *options], input=path.read_bytes(), timeout=10))
            assert report[key] == expected, [k for k in expected if report[key].get(k) != expected[k]]

    first = a.replace(b"a.c", b"@0000000000000001@a.c")
    second = first.replace(b"1@", b"2@")
    branch = b"B 0x80 1 a.c:3 T1\n"
    tail = [b"I 0x100 32 a.c:4 T1\n", branch, b"P1 0x5000 64 a.c:5 T1\n"]
    compare([a, b], [a, b], 2)
    compare([a, b], [b, a], 0)
    movement = [b"O 0x103f 0x103e 4 a.c:1 T1\n", b"V 0x103f 4 a.c:2 T1\n", b"X 0x1040 4 a.c:3 T1\n"]
    compare(movement + [a], movement + [b], 3)
    edited.write_bytes(capture([branch]))
    bad = subprocess.run([sim, "--json", "--lab", "branch.predictor=btfnt", "--incremental-pair", edited],
                         input=capture([branch]), capture_output=True, timeout=10)
    assert bad.returncode == 2 and b"D0/D1" in bad.stderr and not bad.stdout
    compare([first, branch, first], [first, branch, second], 2)
    compare([a, b], [a, b] + tail, 2)
    compare([a, b] + tail, [a, b], 2)
    compare([a, branch, b], [a, branch.replace(b" 1 ", b" 0 "), b], 1)
    # Change a single operand straddling a 64 KiB read. A pipe may also split sooner.
    prefix = [a] * ((65536 - len(b"# hardware-explorer-functions 1\n")) // len(a))
    compare(prefix + [first, b], prefix + [second, b], len(prefix))
    for length in (4095, 4096, 4097):
        start = ([first, branch, b, tail[0]] * 1025)[:length]
        compare(start + [a] + tail, start + [b] + tail, length)

    compare([first, second, a], [first, second, b], 2)
    manifest = b"# hardware-explorer-trace 2\n# capture clang-cl i686-pc-windows-msvc 32 1 2 false\n"
    complete = manifest + a + b + end
    edited.write_bytes(complete)
    valid = subprocess.check_output([sim, "--json", "--incremental-pair", edited], input=complete)
    assert json.loads(valid)["samplingCoverage"] == "unsampled"
    # A split line must be compared in full. The final record need not end with LF.
    edited.write_bytes(capture([a, b]).rstrip())
    assert json.loads(subprocess.check_output([sim, "--json", "--incremental-pair", edited],
                                              input=capture([a, b])))["sharedPrefixEvents"] == 2
    for invalid in (b"x" * 65537 + b"\n" + a + b + end, a, a + end, capture([]), end + a + b, a + b + end * 2,
                    complete.replace(b"1 2 false", b"1 1 false"),
                    complete.replace(b"1 2 false", b"2 2 false"), a + b.replace(b"T1", b"T2") + end,
                    capture([a, b]).replace(b"2 2", b"2 3")):
        edited.write_bytes(invalid)
        failed = subprocess.run([sim, "--json", "--incremental-pair", edited],
                                input=capture([a, b]), capture_output=True, timeout=10)
        assert failed.returncode == 2 and not failed.stdout, failed.stderr
