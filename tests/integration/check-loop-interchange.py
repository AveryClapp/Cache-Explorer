"""Verify suggestions on a trusted example and reject unsafe generalizations."""
from pathlib import Path
import json
import os
import subprocess
import tempfile

root = Path(__file__).resolve().parents[2]
example = (root / "examples/matrix_col.c").read_text()
command = root / "backend/scripts/cache-explore"

with tempfile.TemporaryDirectory() as directory:
    source = Path(directory) / "input.c"
    for flag in ("--v", "--verify"):
        rejected = subprocess.run([command, "optimize", source, flag], capture_output=True)
        assert rejected.returncode == 2 and b"unrecognized arguments" in rejected.stderr
    source.write_text(example)
    output = subprocess.check_output([command, "optimize", source, "--verify-trusted"], text=True,
                                     env=dict(os.environ, HARDWARE_EXPLORER_SAMPLE_RATE="4"))
    result = json.loads(output.splitlines()[-1])
    assert result["compiler"] and result["sampleRate"] == 1
    assert result["change"]["l1DataMisses"] == result["candidate"]["l1DataMisses"] - result["original"]["l1DataMisses"]
    assert '"stdoutMatched": true' in output and output.count("+  for (int i") == 1
    assert source.read_text() == example
    source.write_text("""int main() {
    int a[3][2];
    #define SIZE 2
    for (int j = 0; j < SIZE; j++) {
    #undef SIZE
    #define SIZE 3
    for (int i = 0; i < SIZE; i++) a[i][j] = i + j;
    }}""")
    assert "No supported" in subprocess.check_output([command, "optimize", source], text=True)
    source.write_text("""#define BOUND __LINE__
int main() {
    int a[20][20];
    for (int j = 0; j < BOUND; j++)
    for (int i = 0; i < BOUND; i++) a[i][j] = i + j;
}""")
    assert "No supported" in subprocess.check_output([command, "optimize", source], text=True)
    source.write_text(source.read_text() + """
#define WIDTH (3)
void unused(void) {
  int b[4][3];
  for (int y = 0; y < WIDTH; ++y)
    for (int x = 0; x < 4; ++x)
      b[x][y] = x + y;
}
""")
    mixed = subprocess.check_output([command, "optimize", source], text=True)
    assert "+  for (int x" in mixed and "+    for (int i" not in mixed
    source.write_text(example + "#define WIDTH" + source.read_text().split("#define WIDTH", 1)[1])
    uncalled = subprocess.run([command, "optimize", source, "--verify-trusted"], text=True, capture_output=True)
    assert uncalled.returncode and "every edited site" in uncalled.stderr, uncalled.stderr
    source.write_text(source.read_text().replace("b[x][y] = x + y;", "b[x][y] = x + y; /* ; */"))
    ambiguous = subprocess.run([command, "optimize", source, "--verify-trusted"], text=True, capture_output=True)
    assert ambiguous.returncode and "separate source line" in ambiguous.stderr, ambiguous.stderr
    source.write_text(example.replace("  // Column-major:", "  if (sum) {\n  // Column-major:")
                      .replace("matrix[i][j] = i + j;\n    }\n  }", "matrix[i][j] = i + j; } } } if (sum) {}"))
    ambiguous = subprocess.run([command, "optimize", source, "--verify-trusted"], text=True, capture_output=True)
    assert ambiguous.returncode and "separate source line" in ambiguous.stderr, ambiguous.stderr
    dead = example.replace("  // Column-major:", "  if (sum) {\n  // Column-major:")
    source.write_text(dead.replace("  printf", "  }\n#line 16\n  printf"))
    raw = source.read_bytes()
    for code in (raw, raw.replace(b"\n#line", b"\r#line"), b"\xef\xbb\xbf#line 2\n" + example.encode()):
        source.write_bytes(code)
        remapped = subprocess.run([command, "optimize", source, "--verify-trusted"], text=True, capture_output=True)
        assert remapped.returncode and "unmapped source" in remapped.stderr, remapped.stderr
    source.write_text('#define OFFSET 1\n' + example.replace("i + j;", "i + j + OFFSET;").replace("%d", "%#08x"))
    macro = subprocess.check_output([command, "optimize", source, "--verify-trusted"], text=True)
    assert json.loads(macro.splitlines()[-1])["stdoutMatched"]
    expected = source.with_suffix(".stdout")
    for code, output, status in [(0, "ok", True), (200, "ok", False), (0, "wrong", False)]:
        expected.write_text(output + "\n")
        source.write_text('#include <stdio.h>\nint main() { puts("ok"); return %d; }' % code)
        result = subprocess.run([command, source, "--check-stdout", expected, "--json"], capture_output=True)
        assert (result.returncode == 0) == status, result.stderr
        if code:
            assert subprocess.run([command, source, "--json"], capture_output=True).returncode == 0
    (Path(directory) / "-").write_text("different\n")
    source.write_text('#include <stdio.h>\nint main() { puts("ok"); return 0; }')
    rejected = subprocess.run([command, source, "--check-stdout", "-", "--json"],
                              cwd=directory, capture_output=True)
    assert rejected.returncode and b"stdout differed" in rejected.stderr
    for old, new in [
        ("int matrix", "volatile int matrix"),
        ("int matrix[N][N]", "int matrix[32][N]"),
        ("int matrix[N][N]", "int matrix[N][32]"),
        ("j < N", "j < 1"),
        ("i < N", "i < j"),
        ("matrix[i][j] = i + j", "matrix[i][j] = matrix[j][i]"),
        ("matrix[i][j] = i + j", "matrix[i][j] = ++sum"),
        ("matrix[i][j] = i + j", "matrix[i][j] = printf(\"%d\", i)"),
    ]:
        source.write_text(example.replace(old, new))
        report = subprocess.check_output([command, "optimize", source], text=True)
        assert "No supported" in report, report

    operands = example.replace("int matrix[N][N];", "int matrix[N][N], a[N][N] = {{1}}, b[N][N] = {{2}};")
    operands = operands.replace("matrix[i][j] = i + j;", "matrix[i][j] = a[i][j] + b[i][j];")
    source.write_text(operands)
    verified = subprocess.check_output([command, "optimize", source, "--verify-trusted"], text=True)
    assert json.loads(verified.splitlines()[-1])["stdoutMatched"]
    for operand in ("matrix[i][j]", "a[j][i]", "a[i][j + 1]", "a[i][j++]"):
        source.write_text(operands.replace("a[i][j]", operand))
        assert "No supported" in subprocess.check_output([command, "optimize", source], text=True)
