"""Local macOS housekeeping for Line Call Club. No network or administrator access."""
import argparse
import datetime
import fcntl
import json
import os
from pathlib import Path
import plistlib
import re
import shutil
import signal
import stat
import subprocess
import sys
import tempfile
import time

HOUR = 3600
DAY = 24 * HOUR
LIMIT = 5 * 1024**3
HOME = Path.home()
UID = os.getuid()
STATE = HOME / "Library/Application Support/linecall-club/housekeeping"
LABEL = "club.linecall.housekeeping"
PLIST = HOME / "Library/LaunchAgents" / (LABEL + ".plist")
DOMAIN = "gui/" + str(UID)
TMP = Path(os.environ.get("TMPDIR", "/tmp")).resolve()
SCRATCH = Path("/private/tmp/claude-" + str(UID))
REPO = Path(__file__).resolve().parents[1]
SECRET = re.compile(r"^(\.env($|\.)|\.ssh$|\.git$|\.data$|\.npmrc$)|(?:\.pem|\.key|\.p12|\.age|\.dump|secret-token)$")


def command(*args):
    return subprocess.check_output(args, text=True, errors="replace", stdin=subprocess.DEVNULL)


def git(repo, *args):
    return command("/usr/bin/git", "--no-optional-locks", "-c", "core.fsmonitor=false",
                   "-c", "core.hooksPath=/dev/null", "-C", repo, *args)


def ready(mode, after, now):
    return mode in ("clean", "nightly") and after is not None and now >= after


def private(path):
    return path.resolve() == path and path.lstat().st_uid == UID


def inspect(path, cutoff, ephemeral=False):
    """Count logical bytes, checking nested entries without following links."""
    if not private(path):
        return None
    size = 0
    device = path.stat().st_dev
    pending = [path]
    while pending:
        item = pending.pop()
        info = item.lstat()
        if info.st_uid != UID or info.st_dev != device or info.st_mtime > cutoff:
            return None
        if (SECRET.search(item.name) and not (item == path / ".git" and item.is_file())) or (not ephemeral and item.name in ("PG_VERSION", "Cookies", "Login Data", "cookies.sqlite")):
            return None
        if stat.S_ISLNK(info.st_mode):
            if item == path:
                return None
            continue  # unlink only, never visit the target
        if stat.S_ISDIR(info.st_mode):
            pending.extend(item.iterdir())
        elif stat.S_ISREG(info.st_mode):
            size += info.st_size
        else:
            return None
    return size


def activity():
    # Include working directories as well as files. Do not log other process arguments.
    files = command("/usr/sbin/lsof", "-nP", "-u", str(UID), "-Fpn")
    if not files.startswith("p"):
        raise RuntimeError("Could not verify open files")
    opened = {}
    for line in files.splitlines():
        if line.startswith("p"):
            pid = int(line[1:])
        elif line.startswith("n/"):
            opened.setdefault(pid, []).append(line[1:])
    commands = command("/bin/ps", "-ww", "-U", str(UID), "-o", "command=")
    if not commands.strip():
        raise RuntimeError("Could not verify processes")
    return opened, commands


def busy(root, snapshot):
    files, commands = snapshot
    name = str(root)
    return name in commands or any(f == name or f.startswith(name + "/")
                                   for paths in files.values() for f in paths)


def worktrees(repo):
    for record in git(repo, "worktree", "list", "--porcelain", "-z").split("\0\0"):
        if not record.startswith("worktree "):
            continue
        lines = record.split("\0")
        path = Path(lines[0][9:])
        if path == repo or any(x.startswith(("locked", "prunable")) for x in lines):
            continue
        if path.parent in (HOME / ".t3/worktrees/linecall-club", repo / ".claude/worktrees"):
            if path.is_dir() and private(path):
                yield path


def merged_clean(path):
    # Include ignored files: git worktree remove would otherwise discard them.
    if git(path, "status", "--porcelain", "--ignored", "--untracked-files=all"):
        return False
    return git(path, "rev-list", "--count", "refs/remotes/origin/main..HEAD").strip() == "0"


def scratchpads():
    if SCRATCH.is_dir() and private(SCRATCH):
        for project in SCRATCH.iterdir():
            if not private(project) or not re.fullmatch(r"-Users-[^-]+-(?:Dev-linecall-club|-t3-worktrees-linecall-club-.+)", project.name):
                continue
            for path in project.glob("*/scratchpad"):
                if path.is_dir() and private(path):
                    yield path


def artifacts(parent, worktree):
    for name in (".next", "node_modules", "tsconfig.tsbuildinfo"):
        path = parent / name
        if not path.exists() or not private(path) or (name == "tsconfig.tsbuildinfo" and not path.is_file()):
            continue
        if name == "node_modules" and not all((parent / f).is_file() for f in ("package-lock.json", "node_modules/.package-lock.json")):
            continue
        if name == "node_modules":
            lock = json.loads((parent / "package-lock.json").read_text()).get("packages", {})
            installed = json.loads((path / ".package-lock.json").read_text()).get("packages", {})
            if not installed or any(pkg.get("link") or pkg.get("integrity") != lock.get(key, {}).get("integrity")
                                    or not pkg.get("integrity") for key, pkg in installed.items()):
                continue
        if name == ".next" and not any((path / f).exists() for f in ("BUILD_ID", "cache/turbopack", "dev/cache/turbopack")):
            continue
        if worktree and (git(parent, "ls-files", "--", name) or
                         not git(parent, "check-ignore", "--", name).strip() or
                         git(parent, "status", "--porcelain", "--", "package.json", "package-lock.json")):
            continue
        yield path


def registered(path):
    for marker in (path / "running").iterdir():
        if not marker.name.isdecimal() or not private(marker):
            return True
        try:
            os.kill(int(marker.name), 0)
            return True
        except ProcessLookupError:
            pass
    return False


def disposable(path):
    if not private(path):
        return False
    if re.fullmatch(r"linecall-(chrome|firefox|safari)-\d{13}\.png", path.name) and path.is_file():
        with path.open("rb") as image:
            return image.read(8) == b"\x89PNG\r\n\x1a\n"
    if not path.is_dir():
        return False
    if re.fullmatch(r"linecall-run-[a-zA-Z0-9]{6}", path.name):
        return ((path / "running").is_dir() and private(path / "running")
                and all(re.fullmatch(r"running|safari|(?:browser|season)-[a-zA-Z0-9]{6}", p.name)
                        for p in path.iterdir()))
    return (bool(re.fullmatch(r"linecall-experiment-[a-zA-Z0-9_]{8}", path.name))
            and (path / ".disposable").is_file() and private(path / ".disposable")
            and (path / ".disposable").read_text() == "linecall experiment v1")


def orphan(pid, root, opened):
    # Never act on a stale PID alone. Require the run's own open fixture files.
    if pid <= 1 or not any(f.startswith(str(root) + "/") for f in opened.get(pid, [])):
        return False
    row = command("/bin/ps", "-p", str(pid), "-o", "uid=,ppid=,etime=,comm=").split(None, 3)
    if len(row) != 4 or row[:2] != [str(UID), "1"]:
        return False
    elapsed, program = row[2], Path(row[3].strip()).name
    return (("-" in elapsed or (elapsed.count(":") == 2 and int(elapsed.split(":")[0]) >= 1))
            and bool(re.fullmatch(r"next-server \(v[0-9.]+\)|firefox|Google Chrome", program)))


def sweep(repo, apply, log, now=None):
    now = now or time.time()
    snapshot = activity()
    remaining = LIMIT
    count = 0

    def candidate(path, scope, age, kind):
        nonlocal remaining, count
        cutoff = now - age
        if path.lstat().st_mtime > cutoff or busy(scope, snapshot):
            return
        size = inspect(path, cutoff, kind == "fixture")
        if size is None:
            return
        if size > remaining or count >= 50:
            log(f"held by limit {size} bytes {path}")
            return
        if apply:
            if busy(scope, activity()) or inspect(path, cutoff, kind == "fixture") != size:
                return
            if kind == "fixture" and (not disposable(path) or
                    (path.name.startswith("linecall-run-") and registered(path))):
                return
            log(f"removing {size} bytes {path}")
            if kind == "worktree":
                if not merged_clean(path) or busy(path, activity()):
                    return
                git(repo, "worktree", "remove", str(path))
            elif path.is_dir():
                shutil.rmtree(path)
            else:
                path.unlink()
        remaining -= size
        count += 1
        log(f"{'removed' if apply else 'eligible'} {size} bytes {path}")

    for path in TMP.glob("linecall-*"):
        try:
            if not disposable(path):
                continue
            if path.name.startswith("linecall-run-"):
                for marker in (path / "running").iterdir():
                    if marker.name.isdecimal() and marker.lstat().st_mtime < now - HOUR:
                        pid = int(marker.name)
                        if orphan(pid, path, snapshot[0]):
                            log(f"orphaned test process {pid} {path}")
                            if apply and orphan(pid, path, activity()[0]):
                                os.kill(pid, signal.SIGTERM)
                                log(f"sent SIGTERM to {pid}")
                if registered(path):
                    continue
            candidate(path, path, 30 * DAY if path.suffix == ".png" else DAY, "fixture")
        except (OSError, ValueError, subprocess.CalledProcessError) as e:
            log(f"skipped {path} {e}")

    for root in [*scratchpads(), *worktrees(repo)]:
        try:
            scratch = SCRATCH in root.parents
            scope = root.parent if scratch else root
            if busy(scope, snapshot):
                log(f"active {root}")
                continue
            if scratch:
                size = int(command("/usr/bin/du", "-sk", root).split()[0]) * 1024
                if size >= LIMIT:
                    log(f"large scratchpad {size} bytes {root}")
            else:
                log(f"worktree {root}")
            age = (2 if scratch else 3) * DAY
            if root.stat().st_mtime > now - age or scope.stat().st_mtime > now - age:
                continue
            if not scratch and root.stat().st_mtime < now - 7 * DAY and merged_clean(root):
                candidate(root, scope, 7 * DAY, "worktree")
                continue
            parents = [root]
            if scratch:
                parents.extend(p for p in root.iterdir() if p.is_dir() and private(p))
            for parent in parents:
                for item in artifacts(parent, not scratch):
                    candidate(item, scope, age, "build")
        except (OSError, ValueError, subprocess.CalledProcessError) as e:
            log(f"skipped {root} {e}")
    log(f"{count} items, {LIMIT - remaining} bytes {'removed' if apply else 'eligible within limit'}")


def experiment(args):
    if not args:
        raise SystemExit("Supply a command to run in an empty, disposable directory.")
    path = Path(tempfile.mkdtemp(prefix="linecall-experiment-", dir=TMP))
    (path / ".disposable").write_text("linecall experiment v1")
    print("Disposable working directory", path, flush=True)
    try:
        return subprocess.call(args, cwd=path, env={**os.environ, "TMPDIR": str(path)})
    finally:
        if disposable(path) and not busy(path, activity()) and inspect(path, time.time(), True) is not None:
            shutil.rmtree(path)


def install():
    if git(REPO, "rev-parse", "--show-toplevel").strip() != str(REPO) or not (REPO / "test/runtime/keeper.ts").exists():
        raise SystemExit("Install from the main Line Call Club checkout.")
    if not (REPO / ".git").is_dir():
        raise SystemExit("Install from the main checkout, not a worktree.")
    PLIST.parent.mkdir(parents=True, exist_ok=True)
    script = STATE / "housekeeping.py"
    service = DOMAIN + "/" + LABEL
    config = {
        "Label": LABEL,
        "ProgramArguments": ["/usr/bin/python3", "-I", "-B", str(script), "nightly"],
        "StartCalendarInterval": {"Hour": 3, "Minute": 15},
        "ProcessType": "Background", "Nice": 15,
        "EnvironmentVariables": {"TMPDIR": str(TMP)},
        "StandardErrorPath": str(STATE / "errors.log"),
    }
    if subprocess.run(["/bin/launchctl", "print", service], capture_output=True).returncode == 0:
        command("/bin/launchctl", "bootout", service)
    for target, data in [(script, Path(__file__).read_bytes()), (PLIST, plistlib.dumps(config)),
                         (STATE / "config.json", json.dumps({"repo": str(REPO), "after": time.time() + 3 * DAY}).encode())]:
        with tempfile.NamedTemporaryFile(dir=target.parent, delete=False) as f:
            f.write(data)
        os.replace(f.name, target)
    command("/usr/bin/plutil", "-lint", PLIST)
    command("/bin/launchctl", "bootstrap", DOMAIN, PLIST)
    command("/bin/launchctl", "kickstart", service)
    print("Loaded", service, "at 03:15. First 72 hours are report-only.", STATE)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=["status", "clean", "nightly", "install", "experiment"])
    parser.add_argument("args", nargs=argparse.REMAINDER)
    args = parser.parse_args()
    if sys.platform != "darwin" or UID == 0:
        raise SystemExit("Run as a regular macOS user.")
    if args.mode == "experiment":
        return experiment(args.args)
    os.umask(0o077)
    STATE.mkdir(mode=0o700, parents=True, exist_ok=True)
    if not private(STATE) or STATE.stat().st_mode & 0o022:
        raise SystemExit("Unsafe housekeeping directory")
    if args.mode == "install":
        return install()
    config = STATE / "config.json"
    settings = json.loads(config.read_text()) if config.exists() else {}
    repo = Path(settings.get("repo", REPO))
    after = settings.get("after")
    apply = ready(args.mode, after, time.time())
    with (STATE / "lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        logpath = STATE / "history.log"
        if logpath.exists() and logpath.stat().st_size > 1024**2:
            logpath.replace(STATE / "history.previous.log")
        with logpath.open("a") as stream:
            def log(message):
                line = datetime.datetime.now().isoformat(timespec="seconds") + " " + message
                print(line, file=stream, flush=True)
                if args.mode != "nightly":
                    print(line)
            log(("cleanup" if apply else "report only") + (" | automatic cleanup from " +
                datetime.datetime.fromtimestamp(after).isoformat(timespec="seconds") if after else " | not installed"))
            free = shutil.disk_usage(repo).free
            log(f"{free // 1024**3} GiB free")
            sweep(repo, apply, log)


if __name__ == "__main__":
    sys.exit(main())
