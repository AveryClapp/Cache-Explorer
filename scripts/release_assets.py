"""Prepare or verify the exact LLVM release matrix and pinned source revision."""
import argparse
from hashlib import sha256
from pathlib import Path
import re


PASSES = {f"CacheProfiler-llvm{version}-{platform}.so"
          for version in range(17, 22) for platform in ("linux-x64", "darwin-arm64")}
PASSES.update({"CacheProfiler-llvm18-linux-arm64.so", "CacheProfiler-llvm21-darwin-x64.so"})


def check(root, commit, artifacts=None):
    if not re.fullmatch("[0-9a-f]{40}", commit):
        raise ValueError("Invalid source revision")
    if artifacts:
        root.mkdir()
        for asset in artifacts.rglob("*.so"):
            if asset.name not in PASSES or asset.is_symlink():
                raise ValueError(f"Unexpected pass {asset}")
            # Exclusive creation also rejects duplicate artifact names.
            with (root / asset.name).open("xb") as dest:
                dest.write(asset.read_bytes())
        (root / "SOURCE_COMMIT").write_text(commit + "\n")
    expected = PASSES | {"SOURCE_COMMIT"}
    if not artifacts:
        expected = expected | {"SHA256SUMS"}
    difference = expected ^ {p.name for p in root.iterdir()}
    if difference:
        raise ValueError(f"Release matrix mismatch: {sorted(difference)}")
    for p in root.iterdir():
        if p.is_symlink() or not p.is_file() or not p.stat().st_size:
            raise ValueError(f"Invalid release file {p.name}")
    if (root / "SOURCE_COMMIT").read_bytes() != (commit + "\n").encode():
        raise ValueError("Release revision differs from tag")
    manifest = "".join(f"{sha256((root / name).read_bytes()).hexdigest()}  {name}\n"
                       for name in sorted(PASSES | {"SOURCE_COMMIT"})).encode()
    path = root / "SHA256SUMS"
    if artifacts:
        path.write_bytes(manifest)
    elif path.read_bytes() != manifest:
        raise ValueError("Checksum manifest differs from release assets")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    parser.add_argument("commit")
    parser.add_argument("--artifacts", type=Path)
    check(**vars(parser.parse_args()))
