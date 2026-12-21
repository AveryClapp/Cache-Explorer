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
