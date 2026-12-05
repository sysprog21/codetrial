#!/usr/bin/env python3
"""Run the tests a change adds against the code it fixes, without the fix.

Usage: test-without-fix.py --base REV --head REV [--timeout SECONDS]

A test added with a fix proves something only if it fails without that fix.
In a scratch worktree at the head, every changed file outside tests/ goes back
to the base (a file the change added is removed), the changed tests stay at the
head, and each test entry point they belong to runs once. Prints one JSON
object; each result is one of:

  fails-without-fix   the test catches the defect: it fails on the unfixed
                      code and passes at the head
  fails-at-head       it fails on the unfixed code and fails at the head too,
                      so the failure is not the fix's to claim
  passes-without-fix  the test passes on the unfixed code: it does not pin the fix
  cannot-isolate      it does not build or import without the change (it needs
                      new API), so this run says nothing either way: a Python
                      module that fails to import, a cargo build that fails to
                      compile, a node test file that fails to load, or Python
                      tests whose every failure is an AttributeError,
                      ImportError, NameError, ModuleNotFoundError or
                      FileNotFoundError, or a script that cannot be opened,
                      naming a file the run put back or removed
  no-tests-ran        it ran no test, or skipped every one
  inconclusive        the runner failed with no failing test counted, or was
                      killed before it printed a summary
  runner-missing      cargo, node or Python is not installed
  timeout             it ran past --timeout; the runner and every process it
                      started (its process group) are killed

Entry points: tests/NAME.rs and files under tests/NAME/ run `cargo test --test
NAME`; a unit test body under tests/unit/, which a src/ module compiles in with
#[path], runs `cargo test --lib --bins` (all of them, since the module path does
not mirror the file path), and is cannot-isolate when no #[path] reachable from
src/ names it without the change; tests/check-structure/ runs the structure
tool's end_to_end test;
*.test.js runs `node --test FILE`; tests/test_*.py runs through
scripts/run-python-tests.py, with --processes where scripts/test.sh runs that
file with it. An entry that fails without the fix runs again on the head tree,
and its result says how it ran there under at_head. Unit tests inside a changed
src/ file (a #[test] there) change with the fix and are not separable; they
are listed under not_isolated. Cargo builds into target/without-fix of the repository, so later
runs reuse dependencies.

The tests run the change's own code, so they get no credentials: every
environment variable whose name holds KEY, SECRET, TOKEN, PASSWORD,
CREDENTIAL, JSON, ACCOUNT, AUTH, COOKIE or SESSION (GOOGLE_APPLICATION_CREDENTIALS
among them), every LIVEKIT_*, GH_* and GITHUB_* one, and every one whose value
holds "PRIVATE KEY" is left out of their environment. HOME is an empty scratch
directory, and XDG_CONFIG_HOME, XDG_DATA_HOME, XDG_STATE_HOME and
XDG_CACHE_HOME name their defaults under it, so files under the real one (gh,
gcloud and git credentials, SSH keys) are out of reach by the usual paths.
Every GIT_CONFIG* and GCM_* variable, GIT_ASKPASS, SSH_ASKPASS, GIT_SSH and
GIT_SSH_COMMAND are left out too, and GIT_CONFIG_NOSYSTEM is 1, so git reads
neither the system config nor one the caller named. CARGO_HOME is a .cargo in it that
links each entry of the real one (registry and git caches, locks, bin) but not
credentials, credentials.toml or a config naming a token, password or secret,
so cargo builds from the cache it already has; the linked caches stay
writable. RUSTUP_HOME keeps naming the real toolchain. A test that reads an
absolute path is not stopped.
Exits 0 with a report, 1 when git fails, 2 on a usage error. Runs on Python 3.8
and later.
"""

import argparse
import json
import os
from pathlib import Path
import re
import signal
import subprocess
import sys
import tempfile

# A node test file that cannot load reports itself as one failing test.
NODE_SETUP = re.compile(
    r"ERR_MODULE_NOT_FOUND|does not provide an export named|Cannot find module"
)
# Output with no summary that names why: a Python import at load, a cargo build.
SETUP = re.compile(
    r"^(?:ModuleNotFoundError|ImportError)\b|could not compile|^error\[E\d+\]",
    re.M,
)
# A Python failure that is missing API rather than a caught defect, when it
# names a file the run restored or removed.
MISSING = re.compile(
    r"^(?:AttributeError|ImportError|NameError|ModuleNotFoundError"
    r"|FileNotFoundError)\b|can't open file",
    re.M,
)
# The XDG base directories, at their defaults under the scratch HOME.
XDG_HOMES = {
    "XDG_CONFIG_HOME": ".config",
    "XDG_DATA_HOME": ".local/share",
    "XDG_STATE_HOME": ".local/state",
    "XDG_CACHE_HOME": ".cache",
}
SECRET_NAME = re.compile(
    r"KEY|SECRET|TOKEN|PASSWORD|CREDENTIAL|JSON|ACCOUNT|AUTH|COOKIE|SESSION"
    r"|^(?:LIVEKIT|GH|GITHUB)_"
)
# What leads git back to the real config, credential helpers and SSH keys.
GIT_REACH = re.compile(
    r"^(?:GIT_CONFIG|GCM_)|^(?:GIT|SSH)_ASKPASS$|^GIT_SSH(?:_COMMAND)?$"
)
# Where cargo keeps registry tokens, and what marks a config that holds one.
CARGO_CREDENTIALS = ("credentials", "credentials.toml")
CONFIG_SECRET = re.compile(r"token|password|secret", re.I)


def git(*args, cwd=None):
    return subprocess.run(
        ["git", *args], cwd=cwd, capture_output=True, text=True, check=True
    ).stdout


def changes(base, head):
    """(path at base or None, path at head or None) for each changed file."""
    out = git("diff", "--name-status", "-M", "-z", base, head)
    fields = out.split("\0")
    result, i = [], 0
    while i < len(fields) and fields[i]:
        status = fields[i][0]
        if status in "RC":
            old, new = fields[i + 1], fields[i + 2]
            result.append((old if status == "R" else None, new))
            i += 3
            continue
        path = fields[i + 1]
        result.append(
            (None if status == "A" else path, None if status == "D" else path)
        )
        i += 2
    return result


def is_test(path):
    return path.startswith("tests/") or path.endswith((".test.js", ".test.mjs"))


def node_load_failed(output, path):
    """Whether node's only test is the file `path` itself, failed: it did not
    load, so none of its own tests ran."""
    subtests = set(re.findall(r"^# Subtest: (.*)$", output, re.M))
    return (
        subtests == {path}
        and re.search(r"^not ok \d+ - " + re.escape(path) + r"$", output, re.M)
        is not None
        and NODE_SETUP.search(output) is not None
    )


def counts(output, node_file=None):
    """(executed, failed, setup failed) from the runner's summary, or None.

    Python's runners print "Ran N tests", cargo "test result: ... N passed;
    M failed", node "# pass N" and "# fail M". A test module that could not
    import, or a node file that could not load, is a setup failure, not a
    test that caught the defect.
    """
    ran = re.findall(r"^Ran (\d+) tests?", output, re.M)
    if ran:
        skipped = re.findall(r"skipped=(\d+)|\((\d+) skipped\)", output)
        # An unexpected success fails the run, as scripts/run-python-tests.py
        # and unittest both count it.
        bad = re.findall(r"(?:failures|errors|unexpected successes)=(\d+)", output)
        return (
            sum(map(int, ran)) - sum(int(a or b) for a, b in skipped),
            sum(map(int, bad)),
            "_FailedTest" in output,
        )
    cargo = re.findall(r"test result: \w+\. (\d+) passed; (\d+) failed", output)
    if cargo:
        return (
            sum(int(a) + int(b) for a, b in cargo),
            sum(int(b) for _, b in cargo),
            False,
        )
    passed = re.findall(r"^# pass (\d+)", output, re.M)
    failed = re.findall(r"^# fail (\d+)", output, re.M)
    if passed or failed:
        bad = sum(map(int, failed))
        return (
            sum(map(int, passed)) + bad,
            bad,
            node_file is not None and node_load_failed(output, node_file),
        )
    return None


def only_missing_api(output, gone):
    """Whether every failing Python test in `output` failed for want of a
    file in `gone` (restored to the base or removed): the error or the message
    names the path, or the module a .py path holds."""
    blocks = re.split(r"^={70}$", output, flags=re.M)
    failing = [b for b in blocks if re.match(r"\n(?:FAIL|ERROR): ", b)]
    # A test that passed where it was expected to fail lacks nothing.
    if not failing or re.search(r"unexpected successes=\d", output):
        return False
    names = list(gone)
    names += ["'{}'".format(Path(p).stem) for p in gone if p.endswith(".py")]
    return all(
        MISSING.search(block) and any(name in block for name in names)
        for block in failing
    )


def entry_point(path, root):
    """The command that runs the tests `path` belongs to, or None."""
    parts = path.split("/")
    if parts[0] == "tests" and len(parts) > 1 and parts[1] == "check-structure":
        manifest = "tools/check-structure/Cargo.toml"
        return (
            "check-structure end_to_end",
            [
                "cargo",
                "test",
                "--locked",
                "--manifest-path",
                manifest,
                "--test",
                "end_to_end",
            ],
        )
    if path.endswith(".test.js") or path.endswith(".test.mjs"):
        return (path, ["node", "--test", path])
    if parts[:2] == ["tests", "unit"] and path.endswith(".rs"):
        return ("cargo --lib", ["cargo", "test", "--locked", "--lib", "--bins"])
    if parts[0] == "tests" and path.endswith(".rs"):
        # tests/NAME.rs, or a module under tests/NAME/ of the target that
        # tests/NAME.rs or tests/NAME/main.rs roots.
        name = parts[1] if len(parts) > 2 else Path(parts[1]).stem
        target = root / "tests"
        if (target / (name + ".rs")).is_file() or (target / name / "main.rs").is_file():
            return (
                "cargo --test " + name,
                ["cargo", "test", "--locked", "--test", name],
            )
    if len(parts) == 2 and parts[0] == "tests" and re.match(r"test_.*\.py$", parts[1]):
        runner = root / "scripts" / "run-python-tests.py"
        flags = ["--processes"] if isolated(path, root) else []
        return (path, [sys.executable, str(runner), *flags, path])
    return None


# A file a module pulls in: #[path = "..."] on a mod, or include!("...").
PATH_ATTRIBUTE = re.compile(
    r'#\[path\s*=\s*"([^"]+)"\s*\]|\binclude!\(\s*"([^"]+)"\s*\)'
)


def compiled_in(root):
    """The files under tests/unit/ that a #[path] or include! chain from src/
    compiles in. Both are relative to the directory of the file naming them
    (for a #[path], outside an inline module).
    """
    found, queue = set(), sorted((root / "src").rglob("*.rs"))
    while queue:
        source = queue.pop()
        try:
            text = source.read_text(errors="replace")
        except OSError:
            continue
        for attribute, include in PATH_ATTRIBUTE.findall(text):
            named = source.parent / (attribute or include)
            resolved = Path(os.path.normpath(str(named)))
            if resolved not in found and resolved.is_file():
                found.add(resolved)
                queue.append(resolved)
    return {str(p.relative_to(root)) for p in found if root in p.parents}


def isolated(path, root):
    """Whether the gate, scripts/test.sh, runs `path` with --processes."""
    try:
        gate = (root / "scripts" / "test.sh").read_text(errors="replace")
    except OSError:
        return False
    pattern = r"--processes\b[^\n]*[\"/]" + re.escape(path) + r"\b"
    return re.search(pattern, gate) is not None


def cargo_home(real, home):
    """A CARGO_HOME under `home` that links every entry of the real one, its
    registry and git caches and its locks among them, except the credential
    files and a config that holds a secret."""
    scratch = home / ".cargo"
    scratch.mkdir()
    try:
        entries = sorted(real.iterdir())
    except OSError:
        entries = []
    for entry in entries:
        if entry.name in CARGO_CREDENTIALS:
            continue
        if entry.name in ("config", "config.toml"):
            try:
                if CONFIG_SECRET.search(entry.read_text(errors="replace")):
                    continue
            except OSError:
                continue
        (scratch / entry.name).symlink_to(entry)
    return scratch


def test_env(env, home):
    """`env` without the credentials a test of the change's own code could read,
    with `home` as HOME and the real toolchain kept."""
    real = Path(env.get("HOME") or Path.home())
    kept = {
        name: value
        for name, value in env.items()
        if not SECRET_NAME.search(name.upper())
        and not GIT_REACH.search(name)
        and "PRIVATE KEY" not in value
    }
    kept["GIT_CONFIG_NOSYSTEM"] = "1"
    # The tests run in the scratch tree, so a relative path is made absolute
    # against the caller's directory, as cargo and rustup would read it here.
    real_cargo = Path(os.path.abspath(env.get("CARGO_HOME") or real / ".cargo"))
    kept["CARGO_HOME"] = str(cargo_home(real_cargo, home))
    kept["RUSTUP_HOME"] = os.path.abspath(env.get("RUSTUP_HOME") or real / ".rustup")
    kept["HOME"] = str(home)
    # Set, these would lead gh, git and the rest back to the real config.
    for name, default in XDG_HOMES.items():
        kept[name] = str(home / default)
    return kept


def run(command, cwd, timeout, env, gone=()):
    node_file = command[2] if command[:2] == ["node", "--test"] else None
    # Its own process group, so a timeout also ends what the runner started
    # (test binaries, node children, pool workers) before the tree goes. The
    # output goes to files, not pipes: a child that started a session of its
    # own escapes the group kill, and would hold a pipe open past it.
    with tempfile.TemporaryFile("w+") as out, tempfile.TemporaryFile("w+") as err:
        try:
            proc = subprocess.Popen(
                command,
                cwd=cwd,
                env=env,
                stdout=out,
                stderr=err,
                start_new_session=True,
            )
        except OSError as error:
            return "runner-missing", str(error)
        try:
            proc.wait(timeout=timeout)
        except subprocess.TimeoutExpired:
            os.killpg(proc.pid, signal.SIGKILL)
            proc.wait()
            return "timeout", ""
        finally:
            # A grandchild left behind after a normal exit goes too.
            try:
                os.killpg(proc.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
        out.seek(0)
        err.seek(0)
        output = out.read() + err.read()
    summary = counts(output, node_file)
    if summary is None:
        # No summary: it found no test, it did not build or import, or the
        # runner died. Only a failure it names is the change's new API.
        if proc.returncode == 0 or re.search(r"^no tests found in ", output, re.M):
            return "no-tests-ran", output
        if proc.returncode > 0 and (
            SETUP.search(output)
            or re.search(r"can't open file", output)
            and any(path in output for path in gone)
        ):
            return "cannot-isolate", output
        return "inconclusive", output
    executed, failed, setup = summary
    if setup or (failed and only_missing_api(output, gone)):
        return "cannot-isolate", output
    if failed:
        return "fails-without-fix", output
    if not executed:
        return "no-tests-ran", output
    return ("passes-without-fix" if proc.returncode == 0 else "inconclusive"), output


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--base", required=True)
    parser.add_argument("--head", required=True)
    parser.add_argument("--timeout", type=int, default=1800)
    args = parser.parse_args()
    try:
        top = Path(git("rev-parse", "--show-toplevel").strip())
        base = git("rev-parse", "--verify", args.base + "^{commit}").strip()
        head = git("rev-parse", "--verify", args.head + "^{commit}").strip()
        changed = changes(base, head)
    except subprocess.CalledProcessError as err:
        print("test-without-fix: " + (err.stderr or str(err)).strip(), file=sys.stderr)
        return 1
    tests = sorted({new for _, new in changed if new and is_test(new)})
    # A rename across tests/ is a fix on one side and a test on the other.
    fixes = [
        (
            old if old and not is_test(old) else None,
            new if new and not is_test(new) else None,
        )
        for old, new in changed
    ]
    fixes = [(old, new) for old, new in fixes if old or new]
    report = {
        "base": base,
        "head": head,
        "restored": [],
        "results": [],
        "not_isolated": [],
        "unrunnable": [],
    }
    for _, new in fixes:
        if new and new.startswith("src/") and new.endswith(".rs"):
            text = git("show", head + ":" + new)
            if "#[test]" in text:
                report["not_isolated"].append(new)
    if not tests or not fixes:
        report["note"] = "no tests to run" if not tests else "no fix to remove"
        print(json.dumps(report, indent=2))
        return 0
    with tempfile.TemporaryDirectory(prefix="without-fix-") as scratch:
        home = Path(scratch) / "home"
        home.mkdir()
        env = dict(
            test_env(os.environ, home),
            CARGO_TARGET_DIR=str(top / "target" / "without-fix"),
        )
        tree = Path(scratch) / "tree"
        try:
            git("worktree", "add", "--detach", "--quiet", str(tree), head)
        except subprocess.CalledProcessError as err:
            print("test-without-fix: " + err.stderr.strip(), file=sys.stderr)
            return 1
        try:
            for old, new in fixes:
                if new and new != old:
                    git("rm", "-q", "--", new, cwd=tree)
                if old:
                    git("checkout", base, "--", old, cwd=tree)
                report["restored"].append(old or new)
            gone = {path for pair in fixes for path in pair if path}
            entries, unwired = {}, []
            wired = None
            for path in tests:
                entry = entry_point(path, tree)
                if entry and entry[0] == "cargo --lib":
                    if wired is None:
                        wired = compiled_in(tree)
                    if path not in wired:
                        unwired.append(path)
                        continue
                if entry:
                    entries.setdefault(entry[0], (entry[1], []))[1].append(path)
                elif not (tree / path).is_dir():
                    report["unrunnable"].append(path)
            for name, (command, paths) in sorted(entries.items()):
                outcome, output = run(command, tree, args.timeout, env, gone)
                report["results"].append(
                    {
                        "entry": name,
                        "command": command,
                        "files": paths,
                        "outcome": outcome,
                        "tail": output.splitlines()[-20:],
                    }
                )
            for path in unwired:
                report["results"].append(
                    {
                        "entry": path,
                        "command": [],
                        "files": [path],
                        "outcome": "cannot-isolate",
                        "tail": ["no #[path] from src/ compiles it without the change"],
                    }
                )
            # A failure counts only when the same entry passes with the fix.
            caught = [
                r for r in report["results"] if r["outcome"] == "fails-without-fix"
            ]
            if caught:
                git("reset", "-q", "--hard", head, cwd=tree)
            for result in caught:
                at_head, output = run(result["command"], tree, args.timeout, env)
                if at_head == "passes-without-fix":
                    result["at_head"] = "passes"
                else:
                    result["at_head"] = at_head
                    result["outcome"] = "fails-at-head"
                    result["head_tail"] = output.splitlines()[-20:]
        finally:
            subprocess.run(
                ["git", "worktree", "remove", "--force", str(tree)],
                capture_output=True,
            )
    print(json.dumps(report, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
