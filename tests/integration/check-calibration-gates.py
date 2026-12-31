"""Exercise calibration rejection paths without treating fixtures as measurements."""
from hashlib import sha256
import json
import os
from pathlib import Path
import runpy
import shutil
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
CHECK = ROOT / "backend/scripts/cache-explore-calibration"
BASELINE = ROOT / "validation/validate-against-baseline.sh"


class CalibrationGates(unittest.TestCase):
    def test_local_observations_require_matching_build_and_variant(self):
        validate = runpy.run_path(str(ROOT / "benchmarks/calibration/collect-local.py"))["validate"]
        flags = ["-DRUN_COLUMN_MAJOR=1"]
        tools = {key: {"sha256": "a" * 64} for key in ("instrumentationPass", "runtime", "simulator")}
        tools["compiler"] = dict(path=sys.executable, defines=flags, optLevel="-O2")
        trace = dict(endMarker=True, limitReached=False, eventsEmitted=2, eventsObserved=2)
        fidelity = dict(trace="full", sampleRate=1, cacheSegments=False, eventLimit=2000000)
        result = dict(events=2, traceCompleteness=trace, profile=dict(id="intel"),
                      provenance=dict(toolchain=tools, fidelity=fidelity), levels=dict(l1d=dict(hits=1, misses=2)),
                      summary=dict(estimatedCycles=12), execution=dict(branchPrediction=dict(mispredictions=0)))
        self.assertEqual(validate(result, sys.executable, "intel", flags)["l1DataAccesses"], 3)
        for capture in (dict(truncated=True), dict(sampleRate=2)):
            with self.assertRaisesRegex(ValueError, "inconsistent"):
                validate(dict(result, capture=capture), sys.executable, "intel", flags)
        for obj, key, wrong in ((tools["compiler"], "defines", []), (tools["runtime"], "sha256", None),
                                (trace, "eventsObserved", 3), (fidelity, "sampleRate", 2)):
            original, obj[key] = obj[key], wrong
            with self.assertRaisesRegex(ValueError, "inconsistent"):
                validate(result, sys.executable, "intel", flags)
            obj[key] = original

    def test_local_only_pass_never_falls_back_to_download(self):
        with tempfile.TemporaryDirectory() as directory:
            folder = Path(directory)
            for script in ("cache-explore", "llvm-toolchain.sh", "trace-runtime.sh"):
                shutil.copy(CHECK.parent / script, folder)
            clang = folder / "clang"
            clang.write_text("#!/bin/sh\necho 'clang version 21.0.0'\n")
            clang.chmod(0o700)
            download = folder / "cache-explore-download-pass"
            download.write_text('#!/bin/sh\ntouch "$0.attempted"\nexit 1\n')
            download.chmod(0o700)
            plugin = folder / "pass.so"
            for state in ("missing", "unversioned", "mismatch"):
                if state == "unversioned":
                    plugin.touch()
                if state == "mismatch":
                    (folder / "pass.so.llvm-major").write_text("20\n")
                proc = subprocess.run([folder / "cache-explore", ROOT / "examples/image_blur.c",
                                       "--compiler", folder, "--json"], capture_output=True, text=True,
                                      env=dict(os.environ, HARDWARE_EXPLORER_LOCAL_PASS_ONLY="1",
                                               HARDWARE_EXPLORER_PASS=str(plugin), HARDWARE_EXPLORER_SIM="/usr/bin/true",
                                               HARDWARE_EXPLORER_CACHE_DIR=directory))
                self.assertEqual(proc.returncode, 1, state)
                self.assertIn("A local CacheProfiler build", proc.stderr)
                self.assertFalse((folder / "cache-explore-download-pass.attempted").exists())

    def test_matching_pass_precedes_newer_incompatible_build(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            scripts = root / "backend/scripts"
            scripts.mkdir(parents=True)
            for script in ("cache-explore", "llvm-toolchain.sh", "trace-runtime.sh"):
                shutil.copy(CHECK.parent / script, scripts)
            compiler = root / "clang"
            compiler.write_text("#!/bin/sh\necho 'clang version 21.0.0'\n")
            compare = scripts / "cache-explore-compare"
            compare.write_text('#!/bin/sh\necho "$CACHE_EXPLORER_PASS"\n')
            for path in (compiler, compare):
                path.chmod(0o700)
            for version, layout in ((21, "build/backend/llvm-pass"), (20, "backend/llvm-pass/build")):
                path = root / layout / "CacheProfiler.so"
                path.parent.mkdir(parents=True)
                path.touch()
                os.utime(path, (100-version, 100-version))
                Path(str(path) + ".llvm-major").write_text(str(version))
            workloads = scripts / "cache-explore-workloads"
            workloads.write_text('#!/bin/sh\nexec "$(dirname "$0")/cache-explore" compare "$@"\n')
            workloads.chmod(0o700)
            env = {k: v for k, v in os.environ.items() if not k.endswith("_EXPLORER_PASS")}
            env["HARDWARE_EXPLORER_LOCAL_PASS_ONLY"] = "1"
            result = subprocess.check_output([scripts / "cache-explore", "workloads", "--compiler", root],
                                             text=True, env=env)
            self.assertEqual(Path(result.strip()).resolve(), (root / "build/backend/llvm-pass/CacheProfiler.so").resolve())
            shutil.copy(compare, scripts / "cache-explore-doctor")
            diagnosis = subprocess.check_output([scripts / "cache-explore", "doctor"], text=True,
                                                env=dict(env, HARDWARE_EXPLORER_CC=str(compiler)))
            self.assertEqual(diagnosis, result)

    def test_examples_are_not_measurements(self):
        fixtures = sorted((ROOT / "benchmarks/calibration/evidence").glob("*.example.json"))
        self.assertTrue(fixtures)
        report = json.loads(subprocess.check_output([CHECK, "--json", *fixtures]))
        self.assertTrue(report["packets"])
        self.assertEqual(report["coverage"], [])
        strict = subprocess.run([CHECK, "--json", "--require-coverage", *fixtures], capture_output=True)
        self.assertEqual(strict.returncode, 1)
        gaps = json.loads(strict.stdout)["missingCoverage"]
        self.assertEqual(len(gaps), 6)
        for gap in gaps:
            path = ROOT / "benchmarks/workloads" / (gap["suggestedWorkload"] + ".json")
            self.assertEqual(json.loads(path.read_text())["config"], gap["profileId"])
        for args, error in [(["--require-coverage", "--list"], "cannot be combined"),
                            (["--require-coverge"], "Unknown option")]:
            proc = subprocess.run([CHECK, *args], capture_output=True, text=True)
            self.assertNotEqual(proc.returncode, 0)
            self.assertIn(error, proc.stderr)
        packet = json.loads(Path(report["packets"][0]["file"]).read_text())
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "invalid.json"
            for update in ({"hardwareCounters": {}}, {"simulator": {}},
                           {"simulator": packet["measurements"][1]["simulator"]}):
                bad = {**packet, "measurements": [{**packet["measurements"][0], **update}, packet["measurements"][1]]}
                path.write_text(json.dumps(bad))
                self.assertNotEqual(subprocess.run([CHECK, path], stdout=subprocess.PIPE).returncode, 0)

    def verify_prefetch_commands(self, template, directory):
        packet = json.loads(json.dumps(template))
        raw = (ROOT / "benchmarks/workloads/prefetch-stream-intel.json").read_bytes()
        spec = json.loads(raw)
        source = spec["example"]
        args = f"{source} -O2 --limit {spec['limit']}"
        workload = packet["workload"]
        workload.update(id=spec["id"], eventLimit=spec["limit"], manifestSha256=sha256(raw).hexdigest(),
                        sourceSha256=sha256((ROOT / source).read_bytes()).hexdigest(),
                        command=f"cache-explore experiment {args} --configs intel --variant none --variant stream")
        metric = "levels.l2.misses"
        packet["counterSource"].update(counters=["l2-misses"], metricCounters={metric: ["l2-misses"]})
        for i, row in enumerate(packet["measurements"]):
            row.update(variant=("none", "stream")[i], simulator={metric: 2-i}, hardwareCounters={metric: 2-i})
            row["relationship"].update(metric=metric, expected="stream < none", observed="stream < none")
        path = directory / "prefetch.json"
        path.write_text(json.dumps(packet))
        rejected = subprocess.run([CHECK, "--json", path], capture_output=True)
        self.assertEqual(rejected.returncode, 1)
        self.assertEqual(json.loads(rejected.stdout)["coverage"], [])
        for row in packet["measurements"]:
            row["command"] = f"cache-explore {args} --config intel --prefetch {row['variant']}"
        workload["command"] = packet["measurements"][0]["command"]
        for scope in ({}, {metric: "demand-loads-and-stores"}):
            packet["counterSource"]["metricScope"] = scope
            path.write_text(json.dumps(packet))
            rejected = subprocess.run([CHECK, "--json", path], capture_output=True)
            self.assertEqual(rejected.returncode, 1)
            self.assertIn(b"Counter population mismatch", rejected.stdout)
        packet["counterSource"]["metricScope"] = {metric: "l2-demand-lookups"}
        path.write_text(json.dumps(packet))
        accepted = subprocess.run([CHECK, "--json", path], capture_output=True)
        self.assertEqual(accepted.returncode, 0, accepted.stdout)

    def independent_capture(self, alias, original):
        packet = json.loads(alias.read_text())
        packet["machine"]["cpu"] += " "
        packet["capturedAt"] = "2026-07-02T00:00:01Z"
        alias.write_text(json.dumps(packet))
        repeated = subprocess.run([CHECK, "--json", original, alias], capture_output=True)
        self.assertEqual(repeated.returncode, 1)
        self.assertIn(b"Duplicate capture", repeated.stdout)
        for measurement in packet["measurements"]:
            measurement["wallTimeNs"] = [13, 14, 15, 16, 17]
        alias.write_text(json.dumps(packet))

    def verify_synthetic_coverage(self, template, directory):
        # Test data only. Never write these packets into the evidence directory.
        files = []
        for profile, vendor, cpu, arch in [("intel", "Intel", "Intel 12th", "x86_64"),
                                           ("amd", "AMD", "AMD Zen 4", "x86_64"),
                                           ("apple", "Apple", "Apple M1", "arm64")]:
            for family, subsystem in [("image-blur-stencil", "cacheHierarchy"),
                                      ("branch-pattern", "branchPrediction")]:
                packet = json.loads(json.dumps(template))
                name = f"{family}-{profile}"
                packet.update(profileId=profile, packetId=f"synthetic-{name}")
                packet["machine"].update(cpu=cpu, vendor=vendor, architecture=arch)
                packet["subsystems"][0]["name"] = subsystem
                raw = (ROOT / f"benchmarks/workloads/{name}.json").read_bytes()
                manifest = json.loads(raw)
                source = manifest["example"]
                packet["workload"].update(id=name, manifestSha256=sha256(raw).hexdigest(),
                    sourceSha256=sha256((ROOT / source).read_bytes()).hexdigest(),
                    command=template["workload"]["command"].replace("--configs intel", f"--configs {profile}"))
                if family == "branch-pattern":
                    packet["workload"]["command"] = (
                        f"./backend/scripts/cache-explore experiment {source} -O2 --variant predictable "
                        f"--variant alternating:RUN_ALTERNATING=1 --configs {profile} --limit 2000000")
                    metric = "execution.branchPrediction.mispredictions"
                    packet["counterSource"].update(counters=["branch-misses"],
                                                   metricCounters={metric: ["branch-misses"]}, metricScope={metric: "conditional-branches"})
                    for n, m in enumerate(packet["measurements"]):
                        m.update(variant=["predictable", "alternating"][n],
                                 simulator={metric: n}, hardwareCounters={metric: n})
                        m["relationship"].update(metric=metric, expected="alternating > predictable",
                                                 observed="alternating > predictable")
                files.append(directory / (name + ".json"))
                files[-1].write_text(json.dumps(packet))
        proc = subprocess.run([CHECK, "--require-coverage", "--json", *files], capture_output=True)
        report = json.loads(proc.stdout)
        self.assertEqual(proc.returncode, 0, [p["errors"] for p in report["packets"]])
        self.assertEqual(report["missingCoverage"], [])
        duplicate = subprocess.run([CHECK, "--json", *files, files[0]], capture_output=True)
        self.assertNotEqual(duplicate.returncode, 0)
        self.assertIn(b'Duplicate measurement packet ID', duplicate.stdout)
        subset = subprocess.run([CHECK, "--json", "--max-p95=levels.l1d.hitRate:0.05", files[0], files[3]], capture_output=True)
        self.assertNotEqual(subset.returncode, 0)
        self.assertEqual(json.loads(subset.stdout)["failedLimits"][0]["profileId"], "amd")
        branch = files[-1]
        alias = directory / "alias.json"
        alias.write_text(branch.read_text().replace("synthetic-", "repeated-"))
        branch.write_text(branch.read_text().replace("execution.branchPrediction.", "levels.execution.branchPrediction."))
        repeated = subprocess.run([CHECK, "--json", branch, alias], capture_output=True)
        self.assertEqual(repeated.returncode, 1)
        self.assertIn(b"Duplicate capture", repeated.stdout)
        self.independent_capture(alias, branch)
        combined = json.loads(subprocess.check_output([CHECK, "--json", branch, alias]))
        self.assertEqual([(d["metric"], d["count"]) for d in combined["errorsByProfile"]], [(metric, 4)])
        for scope in ({}, {"levels.execution.branchPrediction.mispredictions": "loads-only"}):
            invalid = json.loads(branch.read_text())
            invalid["counterSource"]["metricScope"] = scope
            branch.write_text(json.dumps(invalid))
            bad = subprocess.run([CHECK, "--json", branch], capture_output=True)
            self.assertNotEqual(bad.returncode, 0)
            self.assertIn(b"Counter population mismatch", bad.stdout)

    def test_measured_claim_requires_matching_artifacts_and_counters(self):
        fixtures = ROOT / "benchmarks/calibration/evidence"
        packet = json.loads(next(fixtures.glob("intel-image-blur-*.json")).read_text())
        packet["workload"]["eventLimit"] = 2000000
        command = packet["workload"]["command"].replace("--limit 100000", "--limit 2000000")
        packet["workload"]["command"] = command
        packet["packetId"] = "synthetic-validation-case"
        packet["benchmarkControls"] = "test only"
        packet["machine"]["cpu"] = "Intel Core i9-12900K"
        packet["toolchain"]["cacheExplorerCommit"] = "1234567"
        for key in ("llvmPassSha256", "runtimeSha256", "simulatorSha256"):
            packet["toolchain"][key] = sha256(key.encode()).hexdigest()
        counters = ["demand-reads", "demand-writes", "demand-read-misses", "demand-write-misses"]
        packet["counterSource"].update(version="test-1", counters=counters,
            metricScope={"levels.l1d.hitRate": "demand-loads-and-stores"},
            metricCounters={"levels.l1d.hitRate": counters})
        for key, name in (("manifestSha256", "benchmarks/workloads/image-blur-stencil-intel.json"),
                          ("sourceSha256", "examples/image_blur.c")):
            packet["workload"][key] = sha256((ROOT / name).read_bytes()).hexdigest()
        for measurement in packet["measurements"]:
            measurement.update(wallTimeNs=[10, 11, 12, 13, 14], maxAbsoluteError=0.02,
                               trace=dict(endMarker=True, limitReached=False, sampleRate=1,
                                          events=100, eventsEmitted=100, eventsObserved=100))
            measurement["relationship"]["metric"] = "levels.l1d.hitRate"
            for source in ("hardwareCounters", "simulator"):
                measurement[source] = {"levels.l1d.hitRate": measurement[source]["l1dHitRate"]}

        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "test.json"

            def check():
                path.write_text(json.dumps(packet))
                proc = subprocess.run([CHECK, "--json", path], capture_output=True)
                report = json.loads(proc.stdout)
                self.assertEqual(bool(report["coverage"]), proc.returncode == 0)
                if proc.returncode:
                    self.assertEqual(report["errorsByProfile"], [])
                else:
                    summary, = report["errorsByProfile"]
                    self.assertEqual(summary["count"], 2)
                    self.assertAlmostEqual(summary["p95AbsoluteError"], 0.02)
                return proc.returncode

            self.assertEqual(check(), 0)
            for metric, cap, passes in [('levels.l1d.hitRate', '.02', True), ('levels.l1d.hitRate', '.01', False), ('absent', '.05', False)]:
                gate = subprocess.run([CHECK, '--json', f'--max-p95={metric}:0{cap}', path], capture_output=True)
                self.assertEqual(gate.returncode == 0, passes)
                self.assertEqual(bool(json.loads(gate.stdout)['failedLimits']), not passes)
            invalid = subprocess.run([CHECK, "--max-p95=levels.l1d.hitRate:2", path], capture_output=True)
            self.assertNotEqual(invalid.returncode, 0)
            self.assertIn(b"0.02", invalid.stderr)
            self.verify_synthetic_coverage(packet, Path(directory))
            self.verify_prefetch_commands(packet, Path(directory))
            alias = Path(directory) / "alias.json"
            alias.write_text(json.dumps({**packet, "profileId": "intel12",
                                         "machine": {**packet["machine"], "cpu": "12th Gen Intel Core i9-12900K"},
                                         "packetId": "synthetic-alias"}).replace("levels.l1d.", "l1d."))
            repeated = subprocess.run([CHECK, "--json", path, alias], capture_output=True)
            self.assertEqual(repeated.returncode, 1)
            self.assertEqual(json.loads(repeated.stdout)["errorsByProfile"][0]["count"], 2)
            self.independent_capture(alias, path)
            merged = json.loads(subprocess.check_output([CHECK, "--json", path, alias]))
            self.assertEqual([row["packets"] for row in merged["coverage"]], [2])
            gaps = merged["missingCoverage"]
            self.assertEqual(len(gaps), 5)
            self.assertNotIn(("intel", "cacheHierarchy"), [(g["profileId"], g["name"]) for g in gaps])
            self.assertEqual([row["count"] for row in merged["errorsByProfile"]], [4])
            single = "./backend/scripts/cache-explore examples/image_blur.c -O2 --config intel --limit 2000000"
            packet["workload"]["command"] = single
            packet["measurements"][0]["command"] = single + " -D RUN_COLUMN_MAJOR=1"
            self.assertEqual(check(), 0)
            del packet["measurements"][0]["command"]
            self.assertNotEqual(check(), 0)
            packet["workload"]["command"] = command
            for obj, key, wrong in (
                (packet["toolchain"], "runtimeSha256", "record-real-runtime-sha256"),
                (packet["counterSource"], "metricCounters", {"levels.l1d.hitRate": ["undeclared"]}),
                (packet["counterSource"], "metricScope", {"levels.l1d.hitRate": "loads-only"}),
                (packet["counterSource"], "version", "record-perf-version"),
                (packet["workload"], "command", command + " --config amd"),
                (packet["workload"], "command", command + " --hardware-lab overrides.json"),
                (packet["workload"], "command", command.replace(":RUN_COLUMN_MAJOR=1", "")),
                (packet["workload"], "command", command + " --variant row"),
                (packet["workload"], "command", command + " -DRUN_COLUMN_MAJOR=1"),
                (packet["workload"], "command", command.replace("2000000", "100000")),
                (packet["workload"], "command", command + " --limit=1"),
                (packet["workload"], "command", command + " --sample 2"),
                (packet["workload"], "command", command.replace("-O2", "-O3")),
                (packet["workload"], "command", command.replace("intel", "amd")),
                (packet["workload"], "command", command.replace("image_blur", "other")),
                (packet["machine"], "cpu", "Apple M3"),
                (packet["machine"], "powerMode", ""),
                (packet["measurements"][0]["trace"], "sampleRate", 2),
                (packet["measurements"][0]["trace"], "limitReached", True),
                (packet["measurements"][0]["trace"], "events", 101),
                (packet["measurements"][0], "maxAbsoluteError", 0.01999),
                (packet["measurements"][1]["relationship"], "metric", "levels.l1d.misses"),
                (packet["measurements"][0], "wallTimeNs", [1]),
                (packet["measurements"][0], "maxAbsoluteError", 0),
                (packet["workload"], "manifestSha256", "a" * 64),
                (packet["workload"], "sourceSha256", "b" * 64),
                (packet["subsystems"][0], "name", "prefetch"),
            ):
                original, obj[key] = obj[key], wrong
                self.assertNotEqual(check(), 0)
                obj[key] = original
            for measurement in packet["measurements"]:
                measurement["hardwareCounters"] = {"hitRate": measurement["simulator"]["levels.l1d.hitRate"]}
            self.assertNotEqual(check(), 0)

    def test_linux_counters_are_complete_and_consistent(self):
        tools = runpy.run_path(str(ROOT / "benchmarks/calibration/collect-local.py"))
        parse = tools["linux_counters"]
        lines = "".join(f"10;;{name};123;100.00\n" for name in tools["PERF"])
        self.assertEqual(parse(lines)["l1DataLoadMisses"], 10)
        for invalid in (lines + lines, lines.replace("10;;cycles", "<not counted>;;cycles"),
                        lines.replace("10;;branches", "1;;branches"), "", lines.replace("10;;instructions", "0;;instructions")):
            with self.assertRaises(ValueError):
                parse(invalid)

    def test_measured_rates_and_missing_counters(self):
        from contextlib import redirect_stdout
        from io import StringIO
        from unittest.mock import patch

        trial = runpy.run_path(str(ROOT / "validation/hardware.py"))
        read = trial["read_counts"]
        names = ["loads", "misses", "l2d_cache", "l2d_cache_refill"]
        rows = "100;;loads\n100;;misses\n10;;l2d_cache_refill\n100;;l2d_cache\n"
        counts = read(rows, names, "access_refill")
        self.assertEqual(counts, {"l1": (0, 100), "l2": (90, 10)})
        for invalid in (rows * 2, rows.replace("100;;loads", "<not counted>;;loads"), ""):
            with self.assertRaises((KeyError, ValueError)):
                read(invalid, names, "access_refill")
        for pair in [(0, 0), (-1, 4), (True, 0)]:
            with self.assertRaises(ValueError):
                trial["rate"](*pair)

        compare = trial["compare"]
        for l1, l2, expected in [(5, 80, True), (6, 80, False), (5, 79, False)]:
            levels = dict(l1d=dict(hits=l1, misses=100-l1), l2=dict(hits=l2, misses=100-l2))
            report = dict(simulator_config="graviton3", vendor="arm", l2_counter_mode="access_refill", suite="bounded-v1", benchmarks={})
            with patch.dict(compare.__globals__, simulate=lambda *_: levels, measure=lambda *_: counts), \
                    redirect_stdout(StringIO()):
                self.assertEqual(compare(report, True), expected)
                self.assertEqual(compare(report, False), expected)
                for mode in (None, "cache-references", "hit_miss"):
                    with self.assertRaises(ValueError):
                        compare({**report, "l2_counter_mode": mode}, False)
                counts_row = report["benchmarks"]["random"]["l2"]
                for invalid in ({"hardware_misses": 0, "hardware_hits": 0}, {"hardware_hit_rate": 42}):
                    report["benchmarks"]["random"]["l2"] = {**counts_row, **invalid}
                    with self.assertRaises(ValueError):
                        compare(report, False)
                for row in report["benchmarks"].values():
                    del row["l2"]
                with self.assertRaises(KeyError):
                    compare(report, False)

    def test_comparison_counters(self):
        from unittest.mock import patch
        with patch.object(sys, "path", [str(ROOT / "validation"), *sys.path]):
            from compare_cache import cachegrind_counts, measured
        rows = "D   refs: 1,020\nD1  misses: 33\nI   refs: 500\nI1  misses: 22\nLLd misses: 10"
        text = "\n".join("==900== " + row for row in rows.splitlines())
        self.assertEqual(cachegrind_counts(text), {"l1d": (1020, 33), "l1i": (500, 22), "l2": (None, 10)})
        for invalid in ("", text + "\n" + text):
            with self.assertRaises(ValueError):
                cachegrind_counts(invalid)
        samples = [f"{n};;L1-dcache-loads;\n2;;L1-dcache-load-misses;" for n in (5, 8)]
        with patch("platform.system", return_value="Linux"), patch.dict(measured.__globals__, perf=lambda *_: samples):
            self.assertEqual(measured(Path("main.c"), "-O2", 2), {"l1d": (6.5, 2)})
            for invalid in ("", "0;;L1-dcache-loads;\n0;;L1-dcache-load-misses;",
                            "1;;L1-dcache-loads;\n2;;L1-dcache-load-misses;"):
                samples[0] = invalid
                with self.assertRaises(ValueError):
                    measured(Path("main.c"), "-O2", 2)

    def test_baseline_fails_closed(self):
        with tempfile.TemporaryDirectory() as directory:
            cli = Path(directory) / "cli"
            cli.write_text("""#!/bin/sh
test "$3" = zen4 && test "$5" = --sample && test "$6" = 1 || exit 1
echo '{"events":20,"provenance":{"fidelity":{"trace":"full","sampleRate":1,"cacheSegments":false}},"traceCompleteness":{"endMarker":true,"limitReached":false,"eventsEmitted":20,"eventsObserved":20},"levels":{"l1d":{"hits":0,"misses":20}}}'
""")
            cli.chmod(0o700)
            path = Path(directory) / "baseline.json"
            records = {p.stem: {"l1": {"hardware_hit_rate": 0}}
                       for p in (ROOT / "validation/benchmarks").glob("*.c")}

            def check():
                path.write_text(json.dumps({"simulator_config": "zen4", "benchmarks": records}))
                return subprocess.run([BASELINE, path], capture_output=True,
                                      env={**os.environ, "CACHE_EXPLORE": str(cli)}).returncode

            self.assertEqual(check(), 0)
            records["random"] = {"hardware_hit_rate": 5}
            self.assertEqual(check(), 0)
            records["random"].update(hardware_loads=100, hardware_misses=95)
            self.assertEqual(check(), 0)
            records["random"]["hardware_misses"] = 99
            self.assertNotEqual(check(), 0)
            records["random"] = {"hardware_hit_rate": 6}
            self.assertNotEqual(check(), 0)
            records["random"]["hardware_hit_rate"] = 0
            cli.write_text(cli.read_text().replace('"eventsObserved":20', '"eventsObserved":21'))
            self.assertNotEqual(check(), 0)
            records.clear()
            self.assertNotEqual(check(), 0)


if __name__ == "__main__":
    unittest.main()
