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

    # Verify the pass runs after inlining. Both callees write through
    # the same helper site. Keep and replay to check self-describing tags.
    source.write_text("""volatile int value;
static inline __attribute__((always_inline)) void set(int n) { value = n; }
__attribute__((noinline)) void first(void) { set(1); }
__attribute__((noinline)) void second(void) { set(2); }
int main(void) { first(); second(); second(); return 0; }
""")
    tagged = subprocess.run([cli, source, "--functions", "--keep", "-O2", "--json"], check=True,
                            env=dict(os.environ, TMPDIR=tmp), capture_output=True, text=True, timeout=30)
    kept = next(line.split(": ", 1)[1] for line in tagged.stderr.splitlines()
                if line.startswith("Instrumented binary: "))
    stats = json.loads(tagged.stdout)["functionSummary"]
    totals = {row["name"]: row["accesses"] for row in stats["functions"]}
    assert totals["first"] == 1 and totals["second"] == 2 and not stats["unmatched"], totals
    rerun = json.loads(subprocess.check_output([cli, "run", "--json", kept], timeout=30))
    rows = rerun["subsystems"]["cacheEvidence"]["lines"]
    assert sum(row["accesses"] for row in rows) == 3
    assert all(not row["file"].startswith("@") for row in rows)
    assert len({(r["file"], r["line"]) for r in rows}) == len(rows)

    source.write_text("""#include <string.h>
_Alignas(64) char dst[512], src[512];
__attribute__((noinline)) void copy(unsigned n) { memcpy(dst, src, n); }
int main(void) { copy(512); return 0; }
""")
    expanded = json.loads(subprocess.check_output([cli, source, "--functions", "--json", "-O0"], timeout=30))
    streams = expanded["functionSummary"]["functions"]
    assert next(f for f in streams if f["name"] == "copy")["accesses"] >= 16
    for key in ("accesses", "misses", "dramFills"):
        assert sum(f[key] for f in streams) == sum(r[key] for r in expanded["subsystems"]["cacheEvidence"]["lines"])

    # Keep spaces and literal escape sequences intact in both tagged and
    # ordinary traces, including paths longer than the old 255-byte slot.
    deep = Path(tmp) / ("dir %20 " + "p" * 160) / ("x" * 96)
    deep.mkdir(parents=True)
    spaced = deep / "@0123456789abcdef@my file.c"
    spaced.write_text("volatile int a;\nint main(void) { a = 7; return 0; }\n")
    for flags in ([], ["--functions"]):
        result = json.loads(subprocess.check_output([cli, spaced, "--json", "-O2", *flags], timeout=30))
        rows = result["subsystems"]["cacheEvidence"]["lines"]
        assert result["traceCompleteness"]["endMarker"] and not result["traceCompleteness"].get("countMismatch")
        assert any(r["file"].endswith(str(spaced)) for r in rows), rows
        if flags:
            assert result["functionSummary"]["unmatched"] == 0
            assert result["functionSummary"]["functions"][0]["accesses"] == 1

    # Use the matching LLVM tools from this CLI run. No huge allocation is
    # needed to check how the hook represents an out-of-range length.
    tools = result["provenance"]["toolchain"]
    llvm = Path(tools["compiler"]["path"]).parent
    unit = Path(tmp) / "transfers.cpp"
    unit.write_text("""extern "C" {
void *memcpy(void *, const void *, __SIZE_TYPE__);
void *memmove(void *, const void *, __SIZE_TYPE__);
void *memset(void *, int, __SIZE_TYPE__);
}
alignas(64) char a[512], b[512];
int main() {
  try { memcpy(a, b, 512); } catch (...) { return 1; }
  memmove(b, a, 512);
  memset(a, 0, 512);
  return 0;
}
void large(void *p) { memset(p, 0, 4294967296ULL); }
""")
    raw = subprocess.check_output([llvm / "clang++", "-g", "-O0", "-Xclang", "-disable-O0-optnone",
                                   "-fno-builtin", "-S", "-emit-llvm", unit, "-o", "-"], timeout=30)
    assert b"invoke ptr @memcpy" in raw
    for pipeline in ("cache-explorer", "cache-explorer-module"):
        ir = subprocess.check_output([llvm / "opt", "-S", "-load-pass-plugin=" + tools["instrumentationPass"]["path"],
                                      "-passes=" + pipeline, "-verify-each"], input=raw, timeout=30,
                                     env=dict(os.environ, HARDWARE_EXPLORER_DESCRIBE_FUNCTIONS="1"))
        assert b"@llvm.global_ctors" in ir and b"@__cache_explorer_functions_v2" in ir
        assert any(b"i32 -1," in line for line in ir.splitlines() if b"call void @__tag_memset" in line)
        instrumented = Path(tmp) / "instrumented.ll"
        instrumented.write_bytes(ir)
        exe = Path(tmp) / "transfer"
        subprocess.run([llvm / "clang++", instrumented, tools["runtime"]["path"], "-pthread", "-o", exe],
                       check=True, timeout=30)
        records = subprocess.check_output([exe], timeout=10).splitlines()
        assert records[0] == b"# hardware-explorer-functions 1"
        assert [line.split()[0] for line in records if line.startswith((b"M ", b"O ", b"Z "))] == [b"M", b"O", b"Z"]

    # More distinct functions than there are filename slots, across a
    # complete buffer wrap. Every event still names the one source file.
    many = Path(tmp) / "many.c"
    many.write_text(r"""#include <stdio.h>
void __cache_explorer_functions_v2(void);
void __tag_mem_load(void *, unsigned int, const char *, unsigned int);
int main(void) {
    char name[64];
    __cache_explorer_functions_v2();
    for (unsigned i = 1; i <= 9000; ++i) {
        snprintf(name, sizeof(name), "\1%016x\2same.c", i);
        __tag_mem_load(name, 1, name, 55);
    }
}
""")
    subprocess.run([llvm / "clang", many, tools["runtime"]["path"], "-pthread", "-o", exe],
                   check=True, timeout=30)
    output = subprocess.check_output([exe], timeout=10).splitlines()
    assert len(output) == 9002 and output[-1] == b"# hardware-explorer-end 9000 9000"
    assert all(f"@{i:016x}@same.c:55 ".encode() in output[i] for i in range(1, 9001))

# Exercise the real Zig wrapper and simulator without requiring Zig. The
# toolchain fixture emits a small executable honoring the trace descriptor.
with tempfile.TemporaryDirectory() as tmp:
    folder = Path(tmp)
    source = folder / "demo.zig"
    source.touch()
    for name in ("zig", "opt", "llc"):
        tool = folder / name
        tool.write_text("#!/bin/sh\nexit 0\n")
        tool.chmod(0o700)
    compiler = folder / "link"
    compiler.write_text("""#!/bin/sh
while [ "$1" != "-o" ]; do shift; done
cat >"$2" <<'EOF'
#!/bin/sh
echo "S 0x300 4 other.c:1 T1"
[ "$HARDWARE_EXPLORER_SAMPLE_RATE" = 3 ] && [ "$HARDWARE_EXPLORER_MAX_EVENTS" = 51 ] || exit 3
echo "I 0x800 16 demo.zig:2 T1" >&3
echo "L 0x400 4 demo.zig:2 T1" >&3
EOF
chmod 700 "$2"
""")
    compiler.chmod(0o700)
    env = dict(os.environ, PATH=tmp + os.pathsep + os.environ["PATH"], CACHE_EXPLORER_CC=str(compiler),
               CACHE_EXPLORER_PASS=str(source), CACHE_EXPLORER_RUNTIME=str(source), CACHE_EXPLORER_SIM=str(sim))
    args = ["--sample", "3", "--limit", "51", "--config", "custom", "--l1-size", "8192",
            "--prefetch", "next", "--timeline-cycles", "1000", "--json"]
    output = json.loads(subprocess.check_output([cli.with_name("cache-explore-zig"), source, *args], env=env, timeout=10))
    assert output["events"] == 2 and output["cacheConfig"]["l1d"]["sizeKB"] == 8
    assert output["subsystems"]["cacheEvidence"]["intervalTargetCycles"] == 1000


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
        report = json.loads(subprocess.check_output(
            [cli, "replay-pair", original, edited, *options], timeout=10,
            env=dict(os.environ, CACHE_EXPLORER_SIM=str(sim))))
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
    compare([first, branch, first], [first, branch, second], 2)
    compare([a, b], [a, b] + tail, 2)
    compare([a, b] + tail, [a, b], 2)
    compare([a, branch, b], [a, branch.replace(b" 1 ", b" 0 "), b], 1)
    for length in (4095, 4096, 4097):
        start = ([first, branch, b, tail[0]] * 1025)[:length]
        compare(start + [a] + tail, start + [b] + tail, length)

    compare([first, second, a], [first, second, b], 2)
    manifest = b"# hardware-explorer-trace 2\n# capture clang-cl i686-pc-windows-msvc 32 1 2 false\n"
    complete = manifest + a + b + end
    edited.write_bytes(complete)
    valid = subprocess.check_output([sim, "--json", "--incremental-pair", edited], input=complete)
    assert json.loads(valid)["samplingCoverage"] == "unsampled"
    for invalid in (a, a + end, capture([]), end + a + b, a + b + end * 2,
                    complete.replace(b"1 2 false", b"1 1 false"),
                    complete.replace(b"1 2 false", b"2 2 false"), a + b.replace(b"T1", b"T2") + end,
                    capture([a, b]).replace(b"2 2", b"2 3")):
        edited.write_bytes(invalid)
        failed = subprocess.run([sim, "--json", "--incremental-pair", edited],
                                input=capture([a, b]), capture_output=True, timeout=10)
        assert failed.returncode == 2 and not failed.stdout, failed.stderr
