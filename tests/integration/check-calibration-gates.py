"""Exercise calibration rejection paths without treating fixtures as measurements."""
from hashlib import sha256
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
CHECK = ROOT / "backend/scripts/cache-explore-calibration"
BASELINE = ROOT / "validation/validate-against-baseline.sh"


class CalibrationGates(unittest.TestCase):
    def test_examples_are_not_measurements(self):
        fixtures = sorted((ROOT / "benchmarks/calibration/evidence").glob("*.example.json"))
        self.assertTrue(fixtures)
        report = json.loads(subprocess.check_output([CHECK, "--json", *fixtures]))
        self.assertTrue(report["packets"])
        self.assertEqual(report["coverage"], [])
        packet = json.loads(Path(report["packets"][0]["file"]).read_text())
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "invalid.json"
            for update in ({"hardwareCounters": {}}, {"simulator": {}},
                           {"simulator": packet["measurements"][1]["simulator"]}):
                bad = {**packet, "measurements": [{**packet["measurements"][0], **update}, packet["measurements"][1]]}
                path.write_text(json.dumps(bad))
                self.assertNotEqual(subprocess.run([CHECK, path], stdout=subprocess.PIPE).returncode, 0)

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
            alias = Path(directory) / "alias.json"
            alias.write_text(json.dumps({**packet, "profileId": "intel12",
                                         "packetId": "synthetic-alias"}).replace("levels.l1d.", "l1d."))
            merged = json.loads(subprocess.check_output([CHECK, "--json", path, alias]))
            self.assertEqual([row["packets"] for row in merged["coverage"]], [2])
            self.assertEqual([row["count"] for row in merged["errorsByProfile"]], [4])
            single = "./backend/scripts/cache-explore examples/image_blur.c -O2 --config intel --limit 2000000"
            packet["workload"]["command"] = single
            packet["measurements"][0]["command"] = single + " -D RUN_COLUMN_MAJOR=1"
            self.assertEqual(check(), 0)
            del packet["measurements"][0]["command"]
            self.assertNotEqual(check(), 0)
            packet["workload"]["command"] = command
            for obj, key, wrong in (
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

    def test_baseline_fails_closed(self):
        with tempfile.TemporaryDirectory() as directory:
            cli = Path(directory) / "cli"
            cli.write_text("""#!/bin/sh
test "$3" = zen4 || exit 1
echo '{"traceCompleteness":{"endMarker":true},"levels":{"l1d":{"hits":0,"misses":20}}}'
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
            records["random"]["hardware_hit_rate"] = 6
            self.assertNotEqual(check(), 0)
            records.clear()
            self.assertNotEqual(check(), 0)


if __name__ == "__main__":
    unittest.main()
