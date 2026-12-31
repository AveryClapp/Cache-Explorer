"""Check release preparation and verification without a registry or credentials."""
from pathlib import Path
import json
import subprocess
import sys
import tempfile
from unittest import TestCase

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts"))
from release_assets import check, PASSES, LEGACY_PASSES, HISTORICAL
from hashlib import sha256

# Expand both the cross-product entries and the two single-version jobs.
workflow = Path(__file__).resolve().parents[2] / ".github/workflows/release.yml"
matrix = json.loads(subprocess.check_output(["ruby", "-ryaml", "-rjson", "-e",
    'puts JSON.generate(YAML.load_file(ARGV[0]).dig("jobs", "build", "strategy", "matrix"))', workflow]))
assets = []
for row in matrix["include"]:
    versions = matrix["llvm-version"] if row["os"] in matrix["os"] else [row["llvm-version"]]
    assets.extend(f"CacheProfiler-llvm{v}-{row['platform']}.so" for v in versions)
assert set(assets) == PASSES and len(assets) == len(PASSES) == 12
with tempfile.TemporaryDirectory() as tmp:
    root, src = Path(tmp) / "release", Path(tmp) / "artifacts"
    src.mkdir()
    for name in PASSES:
        (src / name).write_bytes(name.encode())
    commit = "a" * 40
    check(root, commit, src)
    check(root, commit)
    rejects = TestCase().assertRaises
    rejects(ValueError, check, root, "b" * 40)
    asset = root / sorted(PASSES)[0]
    for path in [asset, root / "SHA256SUMS"]:
        original = path.read_bytes()
        for invalid in [b"", original + original]:
            path.write_bytes(invalid)
            rejects(ValueError, check, root, commit)
        path.write_bytes(original)
    asset.rename(root / "unexpected.so")
    rejects(ValueError, check, root, commit)
    (src / "nested").mkdir()
    (src / "nested" / asset.name).write_bytes(b"extra")
    rejects(FileExistsError, check, Path(tmp) / "duplicate", commit, src)
    (src / asset.name).unlink()
    (src / "nested" / asset.name).unlink()
    rejects(ValueError, check, Path(tmp) / "missing", commit, src)

    legacy = Path(tmp) / "historical"
    legacy.mkdir()
    for name in LEGACY_PASSES:
        (legacy / name).write_bytes(name.encode())
    (legacy / "SHA256SUMS").write_text("".join(
        f"{sha256(name.encode()).hexdigest()}  {name}\n" for name in sorted(LEGACY_PASSES)))
    for tag, revision in HISTORICAL.items():
        check(legacy, revision, tag=tag)
        rejects(ValueError, check, legacy, commit, tag=tag)
        rejects(ValueError, check, legacy, revision, tag="v2.0.0")
    (legacy / name).write_bytes(b"changed")
    rejects(ValueError, check, legacy, revision, tag=tag)
