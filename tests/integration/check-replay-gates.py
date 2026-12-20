"""Exercise paired RSS checks with one missing trial and no timing noise."""
from contextlib import redirect_stdout
from io import StringIO
import json
from pathlib import Path
import runpy
import subprocess
import sys
from tempfile import TemporaryDirectory
from unittest.mock import patch

bench = Path(__file__).resolve().parents[2] / "benchmarks"
main = runpy.run_path(str(bench / "regression.py"))["main"]


def check(missing=None):
    def measure(binary, path, count, pattern, expected):
        if count == 1_000_000 and binary == missing:
            return 1, next(readings)
        return 1, 120 if binary == candidate else 100

    candidate, base = (bench / name for name in ("regression.py", "replay_history.py"))
    readings = iter([100, 0, 100, 100])  # warm-up, then three measured trials
    args = ["regression", str(candidate), "--base", str(base), "--runs", "3", "--max-rss-ratio", "1.2"]
    output = StringIO()
    with patch.object(sys, "argv", args), patch.object(sys, "platform", "linux"), redirect_stdout(output), \
            patch.dict(main.__globals__, workload=lambda *args: None, run=measure):
        try:
            main()
        except SystemExit as error:
            assert missing and "peak RSS unavailable" in str(error), error
        else:
            assert missing is None
    report = json.loads(output.getvalue())
    assert report["cases"][-1]["peak_rss_ratio"] == (None if missing else 1.2)
    return report


check()
check(bench / "replay_history.py")
with TemporaryDirectory() as folder:
    report = check(bench / "regression.py")
    path = Path(folder) / "replay.json"
    path.write_text(json.dumps(report))
    subprocess.run([sys.executable, bench / "replay_history.py", path], cwd=folder, check=True)
    assert "Unavailable" in path.with_name("history.html").read_text()
