"""Verify suggestions on a trusted example and reject unsafe generalizations."""
from pathlib import Path
import subprocess
import tempfile

root = Path(__file__).resolve().parents[2]
example = (root / "examples/matrix_col.c").read_text()
command = root / "backend/scripts/cache-explore"

with tempfile.TemporaryDirectory() as directory:
    source = Path(directory) / "input.c"
    source.write_text(example)
    output = subprocess.check_output([command, "optimize", source, "--verify-trusted"], text=True)
    assert '"stdoutMatched": true' in output and output.count("+  for (int i") == 1
    assert source.read_text() == example
    for old, new in [
        ("int matrix", "volatile int matrix"),
        ("i < N", "i < j"),
        ("matrix[i][j] = i + j", "matrix[i][j] = matrix[j][i]"),
        ("matrix[i][j] = i + j", "matrix[i][j] = ++sum"),
        ("matrix[i][j] = i + j", "matrix[i][j] = printf(\"%d\", i)"),
    ]:
        source.write_text(example.replace(old, new))
        report = subprocess.check_output([command, "optimize", source], text=True)
        assert "No supported" in report, report
