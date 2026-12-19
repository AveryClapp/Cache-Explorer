"""Check replay identity, ordered changes, partial inputs and cache permissions."""
import fcntl
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile

root = Path(__file__).resolve().parents[2]
sim = root / "backend/cache-simulator/build/cache-sim"
wrapper = root / "backend/scripts/incremental-replay.py"
a, b = b"L 0x1000 8 a.c:1 T1\n", b"S 0x2000 8 a.c:2 T1\n"
end = b"# hardware-explorer-end 2 2\n"

with tempfile.TemporaryDirectory() as tmp:
    def run(trace, hit=False, config="educational"):
        args = [sim, "--json", "--expect-trace-end", "--config", config]
        output = subprocess.run([sys.executable, wrapper, *args], input=trace,
                                env=dict(os.environ, CACHE_EXPLORER_REPLAY_DIR=tmp),
                                capture_output=True, check=True)
        assert (b"replay hit" in output.stderr) == hit
        assert json.loads(output.stdout) == json.loads(subprocess.check_output(args, input=trace))

    unrelated = [Path(tmp) / (name + ".cache") for name in "0123456789abcdef"]
    for item in unrelated:
        item.write_text("user data")
    run(a+b+end)
    assert all(item.read_text() == "user data" for item in unrelated)
    run(a+b+end, True)
    cache = Path(tmp) / "hardware-explorer-replay-v1"
    pending = cache / ".pending"
    pending.write_bytes(b"interrupted")
    lock = os.open(cache, os.O_RDONLY | os.O_DIRECTORY)
    try:
        fcntl.flock(lock, fcntl.LOCK_EX)
        run(b+a+end)
        assert pending.read_bytes() == b"interrupted"
    finally:
        os.close(lock)
    run(b+a+end)
    assert not pending.exists()
    run(b+a+end, True)
    run(a+b+end, config="amd")
    for _ in range(2):
        run(a+b)
        run(a+b+end.replace(b"2 2", b"2 3"))
    for item in (Path(tmp) / "hardware-explorer-replay-v1").iterdir():
        assert item.stat().st_mode & 0o077 == 0
    # An unwritable slot must leave neither partial data nor a staging directory.
    with tempfile.TemporaryDirectory() as blocked:
        root_path = Path(blocked) / "hardware-explorer-replay-v1"
        root_path.mkdir(mode=0o700)
        for nibble in "0123456789abcdef":
            (root_path / (nibble + ".cache")).mkdir()
        output = subprocess.run([sys.executable, wrapper, sim, "--json", "--expect-trace-end"],
                                env=dict(os.environ, CACHE_EXPLORER_REPLAY_DIR=blocked),
                                input=a+b+end, capture_output=True, check=True)
        assert json.loads(output.stdout)["events"] == 2
        assert b"Could not save" in output.stderr
        assert len(list(root_path.iterdir())) == 16
    os.chmod(tmp, 0o755)
    run(a+b+end, config="amd")

with tempfile.TemporaryDirectory() as tmp:
    for ext, flags in (("zig", ["--json"]), ("rs", ["--json"]), ("c", []),
                       ("c", ["--json", "--sample", "2"]), ("cpp", ["--json", "--stream"])):
        path = Path(tmp) / ("source." + ext)
        path.touch()
        result = subprocess.run([root / "backend/scripts/cache-explore", path, "--incremental", *flags],
                                capture_output=True)
        assert result.returncode == 2 and b"Incremental replay requires" in result.stderr, result
