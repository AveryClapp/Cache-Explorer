"""Reuse only identical ordered traces with the same simulator and settings."""
from contextlib import suppress
import fcntl
import hashlib
import json
import os
from pathlib import Path
import shutil
import stat
import subprocess
import sys
import tempfile

MAX_REPORT = 2 << 20
MAX_TRACE = 256 << 20


def complete(data):
    try:
        result = json.loads(data)
        end = result["traceCompleteness"]
        capture = result.get("capture", {})
        return (capture.get("sampleRate", 1) == 1 and not capture.get("truncated")
                and end["endMarker"] is True and end["limitReached"] is False
                and not end.get("countMismatch") and not result.get("error")
                and result["events"] == end["eventsEmitted"] == end["eventsObserved"] > 0)
    except (ValueError, KeyError, TypeError, AttributeError, RecursionError):
        return False


def private_directory():
    path = Path(os.environ.get("CACHE_EXPLORER_REPLAY_DIR",
                               Path.home() / ".cache/cache-explorer/replays"))
    path.mkdir(mode=0o700, parents=True, exist_ok=True)
    store = path / "hardware-explorer-replay-v1"
    for directory in (path, store):
        directory.mkdir(mode=0o700, exist_ok=True)
        info = directory.lstat()
        if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
            raise PermissionError("replay directory must be private")
    return store


def main(command):
    try:
        command[0] = shutil.which(command[0]) or command[0]
        root = private_directory()
    except OSError:
        print("Incremental cache unavailable. Running normally.", file=sys.stderr)
        os.execvp(command[0], command)
    digest = hashlib.sha256(json.dumps(command).encode())
    def identity(info):
        return info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns

    with open(command[0], "rb") as binary:
        original = identity(os.fstat(binary.fileno()))
        for block in iter(lambda: binary.read(1 << 20), b""):
            digest.update(block)
    with tempfile.TemporaryFile() as trace:
        for block in iter(lambda: sys.stdin.buffer.read(1 << 20), b""):
            if trace.tell() + len(block) > MAX_TRACE:
                # Keep the complete input even when it exceeds the spool budget.
                trace.seek(0)
                with subprocess.Popen(command, stdin=subprocess.PIPE) as proc:
                    try:
                        for source in (trace, sys.stdin.buffer):
                            if source is sys.stdin.buffer:
                                proc.stdin.write(block)
                            for part in iter(lambda: source.read(1 << 20), b""):
                                proc.stdin.write(part)
                        proc.stdin.close()
                    except BrokenPipeError:
                        pass
                    return proc.wait()
            trace.write(block)
            digest.update(block)
        key = digest.hexdigest()
        # Fixed slots bound disk use, including under concurrent replacement.
        slot = root / (key[0] + ".cache")
        try:
            with os.fdopen(os.open(slot, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb") as saved:
                info = os.fstat(saved.fileno())
                if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
                    raise PermissionError("invalid replay slot")
                tag = saved.read(64)
                checksum = saved.read(32)
                data = saved.read(MAX_REPORT + 1)
            if (len(data) <= MAX_REPORT and tag == key.encode()
                    and hashlib.sha256(key.encode() + data).digest() == checksum and complete(data)
                    and identity(os.stat(command[0])) == original):
                print("Incremental replay hit", file=sys.stderr)
                sys.stdout.buffer.write(data)
                return 0
        except OSError:
            pass
        trace.seek(0)
        with subprocess.Popen(command, stdin=trace, stdout=subprocess.PIPE) as proc:
            data = proc.stdout.read(MAX_REPORT + 1)
            sys.stdout.buffer.write(data)
            shutil.copyfileobj(proc.stdout, sys.stdout.buffer)
            status = proc.wait()
    if status == 0 and len(data) <= MAX_REPORT and complete(data):
        try:
            if identity(os.stat(command[0])) != original:
                return status
            # One staging file even across crashes. Readers only see atomic
            # replacements. A competing writer skips storage without waiting.
            fd = os.open(root, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
            try:
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                pending = '.pending'
                with suppress(FileNotFoundError):
                    os.unlink(pending, dir_fd=fd)
                try:
                    with os.fdopen(os.open(pending, os.O_WRONLY | os.O_CREAT | os.O_EXCL,
                                           0o600, dir_fd=fd), 'wb') as output:
                        output.write(key.encode() + hashlib.sha256(key.encode() + data).digest() + data)
                    os.replace(pending, slot.name, src_dir_fd=fd, dst_dir_fd=fd)
                finally:
                    with suppress(FileNotFoundError):
                        os.unlink(pending, dir_fd=fd)
            finally:
                os.close(fd)
        except OSError:
            print("Could not save incremental result", file=sys.stderr)
    return status


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
