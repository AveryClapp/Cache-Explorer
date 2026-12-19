"""List modified standalone examples for a trusted CI matrix, without executing them."""
import argparse
import json
import re
import subprocess

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("base")
parser.add_argument("patterns", nargs="+")
args = parser.parse_args()
if not re.fullmatch(r"[0-9a-f]{40}", args.base):
    parser.error("use a full commit SHA")
paths = subprocess.check_output([
    "git", "diff", "--no-renames", "--diff-filter=M", "--name-only", "-z",
    args.base, "HEAD", "--", *[":(glob)" + pattern for pattern in args.patterns],
]).split(b"\0")
print(json.dumps([p.decode("ascii") for p in paths
                  if re.fullmatch(rb"[A-Za-z0-9_][A-Za-z0-9_./-]*\.(c|cpp|cc|cxx)", p)]))
