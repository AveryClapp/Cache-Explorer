"""Check both matrix formats without compiling or executing candidate files."""
import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory

selector = Path(__file__).resolve().parents[2] / 'action/changed-sources.py'
with TemporaryDirectory() as folder:
    def git(*args):
        return subprocess.check_output(['git', *args], cwd=folder, text=True).strip()

    def commit():
        git('add', '.')
        git('-c', 'user.name=Test', '-c', 'user.email=test@example.org',
            'commit', '--no-gpg-sign', '-m', 'fixture')
        return git('rev-parse', 'HEAD')

    git('init', '-q')
    files = Path(folder) / 'examples'
    files.mkdir()
    for name in ('same.c', 'old.cc', 'edit.cpp'):
        (files / name).write_text('before')
    base = commit()
    (files / 'old.cc').unlink()
    for name in ('new.c', 'edit.cpp', 'ignored.txt', 'bad name.c'):
        (files / name).write_text('after')
    commit()

    def rows(*options):
        return json.loads(subprocess.check_output(
            [sys.executable, selector, *options, base, 'examples/**/*'], cwd=folder))

    assert rows() == ['examples/edit.cpp']
    assert rows('--matrix') == [{'path': 'examples/edit.cpp', 'hasBaseline': True},
                                {'path': 'examples/new.c', 'hasBaseline': False}]


# Check the actual comment formatter without contacting GitHub.
action = selector.with_name("action.yml").read_text()
assert "GATE: ${{ steps.analyze.outputs.gate }}" in action
status = action[action.index('case "$GATE"'):].split("esac", 1)[0] + 'esac\nprintf "%s" "$STATUS_TEXT"'
for gate, expected in [("fail", "Failed configured checks"), ("pass", "Analysis complete"), ("", "Checks unavailable")]:
    assert subprocess.check_output(["bash", "-c", status], text=True,
                                   env={"GATE": gate, "L1_HIT_RATE": "0.99"}) == expected
