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
                                capture_output=True, check=True, timeout=10)
        assert (b"replay hit" in output.stderr) == hit
        assert json.loads(output.stdout) == json.loads(subprocess.check_output(args, input=trace))

    unrelated = [Path(tmp) / (name + ".cache") for name in "0123456789abcdef"]
    for item in unrelated:
        item.write_text("user data")
    run(a+b+end)
    assert all(item.read_text() == "user data" for item in unrelated)
    run(a+b+end, True)
    cache = Path(tmp) / "hardware-explorer-replay-v1"
    slot, = cache.glob("*.cache")
    raw = slot.read_bytes()
    # A report can still be structurally complete after corruption.
    record = json.loads(raw[96:])
    record["levels"]["l1d"]["hits"] += 1
    slot.write_bytes(raw[:96] + json.dumps(record).encode())
    run(a+b+end)
    run(a+b+end, True)
    # A different complete entry cannot supply a replacement checksum and payload.
    run(b+a+end, config="apple")
    foreign = next(p.read_bytes() for p in cache.glob("*.cache") if p.read_bytes()[:64] != raw[:64])
    slot.write_bytes(raw[:64] + foreign[64:])
    run(a+b+end)
    assert slot.read_bytes() == raw
    for path in cache.glob("*.cache"):
        if path != slot:
            path.unlink()
    slot.unlink()
    os.mkfifo(slot)
    run(a+b+end)
    target = Path(tmp) / "external"
    target.write_bytes(slot.read_bytes())
    target.chmod(0o600)
    slot.unlink()
    slot.symlink_to(target)
    run(a+b+end)
    assert not slot.is_symlink() and target.read_bytes() == raw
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
        for rate, cut in ((4, "false"), (1, "true")):
            header = f"# hardware-explorer-trace 2\n# capture clang-cl i686-pc-windows-msvc 32 {rate} 2000000 {cut}\n"
            run(header.encode()+a+b+end)
        run(a+b+end.replace(b"2 2", b"2 3"))
    for item in (Path(tmp) / "hardware-explorer-replay-v1").iterdir():
        assert item.stat().st_mode & 0o077 == 0
    # Simulate a directory rotation between validation and writing.
    with tempfile.TemporaryDirectory() as moved:
        script = """import os, pathlib, runpy, sys
app = runpy.run_path(sys.argv[1])
fd = app['private_directory']()
base = pathlib.Path(os.environ['CACHE_EXPLORER_REPLAY_DIR'])
active = base / 'hardware-explorer-replay-v1'
active.rename(base / 'old')
active.mkdir()
sys.exit(app['replay'](sys.argv[2:], fd))"""
        subprocess.run([sys.executable, "-c", script, wrapper, sim, "--json", "--expect-trace-end"],
                       env=dict(os.environ, CACHE_EXPLORER_REPLAY_DIR=moved),
                       input=a+b+end, capture_output=True, check=True, timeout=10)
        assert not list((Path(moved) / cache.name).iterdir())
        assert len(list((Path(moved) / "old").glob("*.cache"))) == 1
    # An unwritable slot must leave neither partial data nor a staging directory.
    with tempfile.TemporaryDirectory() as blocked:
        root_path = Path(blocked) / "hardware-explorer-replay-v1"
        root_path.mkdir(mode=0o700)
        for nibble in "0123456789abcdef":
            (root_path / (nibble + ".cache")).mkdir()
        output = subprocess.run([sys.executable, wrapper, sim, "--json", "--expect-trace-end"],
                                env=dict(os.environ, CACHE_EXPLORER_REPLAY_DIR=blocked),
                                input=a+b+end, capture_output=True, check=True, timeout=10)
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

# A fixed dedicated trace avoids dependence on ASLR or allocator addresses.
with tempfile.TemporaryDirectory() as tmp:
    cli = root / "backend/scripts/cache-explore"
    fixture = Path(tmp) / "emit"
    fixture.write_bytes(b"#!/bin/sh\ncat >&3 <<'TRACE'\n" + a + b + end + b"TRACE\n")
    fixture.chmod(0o700)
    for config, hit in (("intel", False), ("intel", True), ("amd", False)):
        out = subprocess.run([cli, "run", "--incremental", "--json", "--config", config, fixture],
                             env=dict(os.environ, CACHE_EXPLORER_REPLAY_DIR=tmp, HARDWARE_EXPLORER_SIM=sim.name,
                                      PATH=str(sim.parent) + os.pathsep + os.environ["PATH"]),
                             timeout=10, capture_output=True, check=True)
        assert (b"replay hit" in out.stderr) == hit, out.stderr
        if hit:
            assert json.loads(out.stdout) == previous
        previous = json.loads(out.stdout)

    # The compare launcher compiles once and replays its dedicated capture
    # for each profile. Substitute a fixture builder to control trace identity.
    compiler = Path(tmp) / "fixture-builder"
    compiler.write_text("""#!/bin/sh
if [ "$1" = "--version" ]; then echo "clang version 21.0.0"; exit 0; fi
while [ "$#" -gt 1 ] && [ "$1" != "-o" ]; do shift; done
[ "$1" = "-o" ] && cp "$EMITTER" "$2" && chmod 700 "$2"
""")
    compiler.chmod(0o700)
    for name in ("clang", "clang++"):
        (Path(tmp) / name).symlink_to(compiler)
    source = Path(tmp) / "input.c"
    source.touch()
    env = dict(os.environ, CACHE_EXPLORER_PASS=str(source), CACHE_EXPLORER_RUNTIME=str(source),
               CACHE_EXPLORER_SIM=str(sim), CACHE_EXPLORER_CC=str(compiler), EMITTER=str(fixture),
               CACHE_EXPLORER_REPLAY_DIR=tmp)
    Path(str(source) + ".llvm-major").write_text("21\n")
    cli_env = dict(env, HARDWARE_EXPLORER_LOCAL_PASS_ONLY="1", HARDWARE_EXPLORER_SIM=sim.name,
                   CACHE_EXPLORER_REPLAY_DIR=str(Path(tmp) / "source"), PATH=str(sim.parent) + os.pathsep + env["PATH"])
    for hit in (False, True):
        out = subprocess.run([cli, source, "--compiler", tmp, "--json", "--incremental", "--config", "apple"],
                             env=cli_env, capture_output=True, timeout=10)
        assert out.returncode == 0 and (b"replay hit" in out.stderr) == hit, (out.stderr, out.stdout[:300])
    # Slots use a four-bit prefix, so two profiles can evict one another.
    # Replay one immediately before adding the second to test both outcomes.
    for profiles, hits in (("intel", 0), ("intel", 1), ("intel,apple", 1)):
        out = subprocess.run([cli.with_name("cache-explore-compare"), "--incremental", "--json",
                              "--configs", profiles, source], env=env, capture_output=True, timeout=10)
        assert out.returncode == 0 and out.stderr.count(b"replay hit") == hits, out.stderr
        report = json.loads(out.stdout)
        assert set(report["configs"]) == set(profiles.split(","))
        if hits and profiles == "intel":
            assert report["configs"] == previous
        previous = report["configs"]

# Function fingerprints describe optimized bodies and never license reuse
# across a different incoming execution history.
with tempfile.TemporaryDirectory() as tmp:
    source = Path(tmp) / "functions.c"

    def functions(constant):
        source.write_text(f"""volatile int sink;
__attribute__((noinline)) int add(int x) {{ return x + {constant}; }}
int main(void) {{
    sink = add(3);
    return 0;
}}
""")
        report = json.loads(subprocess.check_output(
            [cli, source, "--incremental", "--json", "-O0"],
            env=dict(os.environ, CACHE_EXPLORER_REPLAY_DIR=tmp), timeout=30))
        summary = report["functionSummary"]
        assert summary["available"]
        functions = summary["functions"]
        assert {f["name"] for f in functions} == {"main", "add"}
        lines = report["subsystems"]["cacheEvidence"]["lines"]
        for metric in ("accesses", "misses", "dramFills"):
            assert sum(r[metric] for r in lines) == sum(f[metric] for f in functions)
        return {f["name"]: f["ir"] for f in functions}

    first = functions(1)
    assert functions(1) == first
    assert functions(2)["add"] != first["add"]

    # No per-site evidence means unknown totals, even for an identified function.
    info = subprocess.run([root / "backend/scripts/cache-explore-enrich-json"],
        input=json.dumps({"levels": {}, "events": 100, "threads": 2}),
        env=dict(os.environ, HARDWARE_EXPLORER_FUNCTION_MAP=json.dumps(
            {"name": "main", "ir": first["main"], "sites": [["a.c", 1]]})),
        text=True, capture_output=True, check=True)
    assert json.loads(info.stdout)["functionSummary"] == {
        "available": False, "functions": [{"name": "main", "ir": first["main"]}]}

    zig = source.with_suffix(".zig")
    zig.touch()
    invalid = subprocess.run([cli, zig, "--functions", "--json"], capture_output=True)
    assert invalid.returncode == 2 and b"requires C/C++" in invalid.stderr

    # Distinct optimized functions share a line, while the bulk of main
    # falls outside the top 24 returned sites.
    source.write_text("""volatile int x;
__attribute__((noinline)) void left(void) { x = 1; } __attribute__((noinline)) void right(void) { x = 2; }
int main(void) {
    left(); right(); right();
""" + "    x = 3;\n" * 40 + "    return 0;\n}\n")
    result = json.loads(subprocess.check_output([cli, source, "--json", "--functions", "-O0"], timeout=30))
    report = result["functionSummary"]
    by_name = {f["name"]: f for f in report["functions"]}
    assert report["available"] and report["unmatched"] == 0
    assert by_name["left"]["accesses"] == 1 and by_name["right"]["accesses"] == 2
    assert by_name["right"]["transitions"] == [1, 0, 0, 0, 0]
    assert by_name["main"]["accesses"] >= 40
    assert sum(f["accesses"] for f in by_name.values()) == result["subsystems"]["memorySystem"]["demandAccesses"]
    assert all(sum(f["transitions"]) == f["accesses"] - 1 for f in by_name.values())
    rows = result["subsystems"]["cacheEvidence"]["lines"]
    assert len(rows) == 24 and sum(row["accesses"] for row in rows) < 43
    assert all("@" not in row["file"] for row in rows)
    assert all("functionName" not in row for row in rows if row["line"] == 2)
