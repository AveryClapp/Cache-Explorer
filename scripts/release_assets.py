"""Prepare or verify the exact LLVM release matrix and pinned source revision."""
import argparse
from hashlib import sha256
from pathlib import Path
import re


LEGACY_PASSES = {f"CacheProfiler-llvm{version}-{platform}.so"
          for version in range(17, 22) for platform in ("linux-x64", "darwin-arm64")}
PASSES = LEGACY_PASSES | {"CacheProfiler-llvm18-linux-arm64.so", "CacheProfiler-llvm21-darwin-x64.so"}
# Only these existing tags shipped ten attested passes without SOURCE_COMMIT.
HISTORICAL = {
    "v0.8.0-hardware-preview": "a557bd13fd250bb16b076f2adc6d08ded309bccb",
    "v1.7.0": "f539df6187122ef564dfaa6b3ec5874eb168c16a",
}


def check(root, commit, artifacts=None, tag=None):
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
    historical = not artifacts and HISTORICAL.get(tag) == commit
    signed = LEGACY_PASSES if historical else PASSES | {"SOURCE_COMMIT"}
    expected = signed
    if not artifacts:
        expected = expected | {"SHA256SUMS"}
    difference = expected ^ {p.name for p in root.iterdir()}
    if difference:
        raise ValueError(f"Release matrix mismatch: {sorted(difference)}")
    for p in root.iterdir():
        if p.is_symlink() or not p.is_file() or not p.stat().st_size:
            raise ValueError(f"Invalid release file {p.name}")
    if not historical and (root / "SOURCE_COMMIT").read_bytes() != (commit + "\n").encode():
        raise ValueError("Release revision differs from tag")
    manifest = "".join(f"{sha256((root / name).read_bytes()).hexdigest()}  {name}\n"
                       for name in sorted(signed)).encode()
    path = root / "SHA256SUMS"
    if artifacts:
        path.write_bytes(manifest)
    elif path.read_bytes() != manifest:
        raise ValueError("Checksum manifest differs from release assets")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    parser.add_argument("commit")
    parser.add_argument("--tag")
    parser.add_argument("--artifacts", type=Path)
    check(**vars(parser.parse_args()))
