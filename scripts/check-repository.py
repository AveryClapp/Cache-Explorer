"""Check public repository contents without reading databases or local secrets."""
from pathlib import Path
import re
import subprocess
from urllib.parse import unquote, urlsplit

ROOT = Path(__file__).resolve().parents[1]
GENERATED = re.compile(
    r"(^|/)(?:node_modules/|vscode-extension/out/|\.env(?:\.(?!.*example$)[^/]+)?$)"
    r"|\.(?:db|sqlite3?)(?:-shm|-wal|-journal)?$|\.latency\.csv$"
)


def check():
    # Include new files for contributors. In CI only the checkout is present.
    files = subprocess.check_output(
        ["git", "ls-files", "--cached", "--others", "--exclude-standard", "-z"],
        cwd=ROOT, text=True,
    ).split("\0")
    for name in files:
        if not name or not (ROOT / name).is_file():
            continue
        if GENERATED.search(name):
            yield f"{name}: remove local data or generated output from Git"
            continue
        if not name.endswith(".md"):
            continue
        doc = ROOT / name
        fenced = False
        for number, line in enumerate(doc.read_text(encoding="utf-8").splitlines(), 1):
            if line.lstrip().startswith(("```", "~~~")):
                fenced = not fenced
                continue
            if fenced:
                continue
            for href in re.findall(r"\]\(([^()\s]+)\)", line):
                url = urlsplit(href)
                if url.scheme or url.netloc or not url.path:
                    continue
                target = doc.parent / unquote(url.path)
                if not target.resolve().is_relative_to(ROOT) or not target.exists():
                    yield f"{name}:{number}: missing link target {href}"


if __name__ == "__main__":
    errors = list(check())
    if errors:
        raise SystemExit("\n".join(errors))
    print("Repository file and Markdown link checks passed.")
