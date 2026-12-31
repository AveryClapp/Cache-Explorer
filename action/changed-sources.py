"""List changed standalone examples for a trusted CI matrix, without executing them."""
import argparse
import json
import re
import subprocess

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("base")
parser.add_argument("patterns", nargs="+")
parser.add_argument("--matrix", action="store_true", help="include new examples without a baseline")
args = parser.parse_args()
if not re.fullmatch(r"[0-9a-f]{40}", args.base):
    parser.error("use a full commit SHA")
paths = subprocess.check_output([
    "git", "diff", "--no-renames", "--diff-filter=AM", "--name-status", "-z",
    args.base, "HEAD", "--", *[":(glob)" + pattern for pattern in args.patterns],
]).split(b"\0")
rows = [{"path": path.decode("ascii"), "hasBaseline": status == b"M"}
        for status, path in zip(paths[::2], paths[1::2])
        if re.fullmatch(rb"[A-Za-z0-9_][A-Za-z0-9_./-]*\.(c|cpp|cc|cxx)", path)]
print(json.dumps(rows if args.matrix else [r["path"] for r in rows if r["hasBaseline"]]))
