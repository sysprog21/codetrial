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
  runner-missing      cargo or node is not installed, or no Python 3.11 or
                      newer was found
  timeout             it ran past --timeout; the runner and every process it
                      started (its process group) are killed

Entry points: tests/NAME.rs and files under tests/NAME/ run `cargo test
--test NAME`; a unit test body under tests/unit/, which a src/ module
compiles in with #[path], runs `cargo test --lib --bins` (all of them, since
the module path does not mirror the file path), and is cannot-isolate when
no #[path] reachable from src/ names it without the change;
tests/check-structure/ runs the structure tool's end_to_end test; *.test.js
runs `node --test --test-reporter=tap FILE`; tests/test_*.py runs through
scripts/run-python-tests.py, with --processes where scripts/test.sh runs
that file with it (a scripts/test.sh it cannot read, or that is no regular
file in the tree, is reported on stderr, and the file runs without). An
entry that fails without the fix runs again in a fresh checkout at the head,
with a fresh home, temporary directory and build target. Its result says how
it ran there under at_head, which is error when that checkout could not be
set up, or no entry point there runs the test, so the failure stays
unconfirmed. Unit tests inside a changed src/ file (a #[test] there) change
with the fix and are not separable; they are listed under not_isolated.

The tests run the change's own code as the caller, with the caller's
filesystem. This script keeps credentials out of their environment and their
cargo home, but it is no sandbox: a test can read or write any path the
caller can, so run an untrusted pull request only inside a container or a
throwaway account. memory.py's default review database sits under the git
common directory, which the scratch worktree shares, so a test that opens
the memory by default reaches the real one. Their environment is an
allowlist: PATH, LANG, LANGUAGE, LC_*, TERM, TZ, USER, LOGNAME, SHELL,
PYTHON, TASK_PYTHON, CODETRIAL_TASK_TOOLS, CC, CXX, AR, PKG_CONFIG_PATH,
SSL_CERT_FILE, SSL_CERT_DIR, RUSTUP_TOOLCHAIN, RUSTFLAGS, RUSTDOCFLAGS,
RUST_BACKTRACE, RUST_MIN_STACK, CARGO_BUILD_*, CARGO_TERM_*,
CARGO_INCREMENTAL, CARGO_NET_OFFLINE, FFMPEG, NO_COLOR, CI and the HTTP
proxy variables, each unless its value holds "PRIVATE KEY" or a URL with a
user in it (https://user:pass@host), or, for a proxy variable, an @
anywhere, as in a user before its host without a scheme (user:pass@host:3128)
or, harmlessly, an @ in a proxy's path. Every other variable is left out:
credentials, paths to real state, git's config and helpers, and the switches
that change a verdict (UPDATE_*_GOLDEN, CODETRIAL_UPDATE_FIXTURES). The report names what was left out under
env_dropped, names only and sorted, so a failure the environment caused can
be told from a real verdict. HOME is an empty scratch directory, and
XDG_CONFIG_HOME, XDG_DATA_HOME, XDG_STATE_HOME and XDG_CACHE_HOME name their
defaults under it, so files under the real one (gh, gcloud and git
credentials, SSH keys) are out of reach by the usual paths.
GIT_CONFIG_NOSYSTEM is 1, so git reads no system config. CARGO_HOME is a
.cargo in it that links the registry and git caches of the real one and
their locks, and holds a copy of its config and of the top-level TOML files
an include in it can name, each unless it names a token, password or secret
or holds a URL with a user in it or a proxy key with one, with or without a
scheme and however the key is quoted or dotted; bin, env and the
credentials files stay out, so cargo builds from the cache it already has.
The linked caches stay writable.
RUSTUP_HOME keeps naming the real toolchain. CARGO_TARGET_DIR and TMPDIR are
replaced, whatever the caller set, by a directory in the scratch one for
each phase. No build cache is shared: each phase builds its dependencies
cold in its own target, so a cargo entry costs a full build per phase and
--timeout must cover it. This is deliberate, as the head phase must not see
what the unfixed run built or left. Every interpreter probe runs isolated
(-I) from an empty directory under the allowlisted environment. Exits 0 with
a report, 1 when git fails before the unfixed tests run, 2 on a usage error.
Runs on Python 3.8 and later.
"""

import argparse
from contextlib import contextmanager
import errno
import functools
import json
import os
from pathlib import Path
import re
import shutil
import signal
import stat
import subprocess
import sys
import tempfile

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
# The only variables the tests see: what the runners need to start and find
# their tools (the locale, the interpreter scripts/test.sh picks, the C and
# Rust toolchain a cargo build reads, ffmpeg for the browser tests). A list of
# what to leave out grew with every review and still passed what changes a
# verdict, such as UPDATE_*_GOLDEN and CODETRIAL_UPDATE_FIXTURES, which make a
# test rewrite its golden and pass, or what reaches real state. CI is passed
# through: it turns some skips in tests/browser and tests/harness into
# failures, and the run without the fix and the one at the head see the same
# value, the one the caller's own gate would.
ALLOWED = frozenset(
    (
        "PATH",
        "LANG",
        "LANGUAGE",
        "TERM",
        "TZ",
        "USER",
        "LOGNAME",
        "SHELL",
        "PYTHON",
        "TASK_PYTHON",
        "CODETRIAL_TASK_TOOLS",
        "CC",
        "CXX",
        "AR",
        "PKG_CONFIG_PATH",
        "SSL_CERT_FILE",
        "SSL_CERT_DIR",
        "RUSTUP_TOOLCHAIN",
        "RUSTFLAGS",
        "RUSTDOCFLAGS",
        "RUST_BACKTRACE",
        "RUST_MIN_STACK",
        "CARGO_INCREMENTAL",
        "CARGO_NET_OFFLINE",
        "FFMPEG",
        "NO_COLOR",
        "CI",
        # A fresh scratch build downloads the webrtc prebuilt, which needs the
        # proxy behind one; a proxy URL with a user still fails the value
        # check below.
        "HTTP_PROXY",
        "HTTPS_PROXY",
        "NO_PROXY",
        "http_proxy",
        "https_proxy",
        "no_proxy",
    )
)
# The families allowed by prefix: the locale categories, and cargo's build and
# terminal settings (jobs, target, color), none of which names a credential.
ALLOWED_PREFIXES = ("LC_", "CARGO_BUILD_", "CARGO_TERM_")
# A URL with a user, and maybe a password, before its host.
URL_CREDENTIALS = re.compile(r"://[^/@\s]+@")
# A proxy names its user the same way with or without a scheme: curl, reqwest
# and cargo read alice:s3cret@proxy:3128 as http://. A proxy variable goes
# whenever its value holds an @: a proxy has no path worth keeping, so one
# with an @ only in a path goes too. Elsewhere an @ before any / is no user,
# as in a locale's de_DE@euro.
PROXY_VARIABLES = frozenset(("HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy"))
# A proxy user in a cargo config, where an @ after the host, in a path, is
# still no user.
PROXY_USER = r"(?:[a-z][a-z0-9+.-]*://)?[^/@\s\"']+@"
# A proxy key with a user in its string value, however TOML spells the key:
# bare, "quoted" or 'quoted', under [http], dotted after http with or without
# spaces, or in an inline table, and the value in any of the four string
# forms. The key is matched wherever it ends a name rather than from the start
# of the line, so an [env] HTTPS_PROXY with a user goes too.
CARGO_PROXY_CREDENTIALS = re.compile(
    r"proxy[\"']?\s*=\s*[\"']{1,3}\s*" + PROXY_USER, re.I
)
# What an offline build reads from CARGO_HOME: the registry and git caches and
# the locks guarding them. Not bin or env, which the caller's shell runs.
CARGO_CACHES = (
    "registry",
    "git",
    ".package-cache",
    ".package-cache-mutate",
    ".global-cache",
)
# What marks a config that holds a registry token.
CONFIG_SECRET = re.compile(r"token|password|secret", re.I)


def git(*args, cwd=None):
    return subprocess.run(
        ["git", *args], cwd=cwd, capture_output=True, text=True, check=True
    ).stdout


def files_holding(rev, text, paths, top):
    """The `paths` whose content at `rev` holds `text`, in one git grep.
    The paths are relative to `top`, the work tree's root: git grep reads
    pathspecs, and writes the names it finds, relative to where it runs."""
    found = subprocess.run(
        ["git", "--literal-pathspecs", "grep", "-l", "-z", "-F", "-e", text]
        + [rev, "--", *paths],
        cwd=str(top),
        capture_output=True,
        text=True,
    )
    # 1 is no match.
    if found.returncode not in (0, 1):
        raise subprocess.CalledProcessError(
            found.returncode, found.args, found.stdout, found.stderr
        )
    prefix = rev + ":"
    return {name[len(prefix) :] for name in found.stdout.split("\0") if name}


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


def node_file_wrapper(output, path):
    """Whether TAP reports only the file, with no test declared in it."""
    subtests = set(re.findall(r"^# Subtest: (.*)$", output, re.M))
    return (
        subtests == {path}
        and re.search(r"^(?:not )?ok \d+ - " + re.escape(path) + r"$", output, re.M)
        is not None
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
        if node_file is not None and node_file_wrapper(output, node_file):
            return (0, 0, bad != 0)
        return (sum(map(int, passed)) + bad, bad, False)
    return None


def only_missing_api(output, gone):
    """Whether every failing Python test in `output` failed for want of a
    file in `gone` (restored to the base or removed): the error or the message
    names the path, or the module a .py path holds. A traceback frame in a
    restored file does not count: the defect under test raises there too."""
    blocks = re.split(r"^={70}$", output, flags=re.M)
    failing = [b for b in blocks if re.match(r"\n(?:FAIL|ERROR): ", b)]
    # A test that passed where it was expected to fail lacks nothing.
    if not failing or re.search(r"unexpected successes=\d", output):
        return False
    names = list(gone)
    for path in (Path(p) for p in gone if p.endswith(".py")):
        # A package's module is named by its dotted path, its __init__.py by
        # the package's.
        parts = (
            path.parent.parts
            if path.name == "__init__.py"
            else path.with_suffix("").parts
        )
        names += [
            "'{}'".format(part) for part in (parts[-1:] + (".".join(parts),)) if part
        ]
    return all(
        any(
            MISSING.search(line) and any(name in line for name in names)
            for line in block.splitlines()
        )
        for block in failing
    )


def gate_python(root, env):
    """Use the gate's explicit interpreter or an already available Python.

    Each probe runs isolated (-I) from one empty directory with the tests'
    environment `env`: run from the checkout, `import cryptography` would
    load a cryptography.py the change planted there.
    """
    configured = env.get("PYTHON")
    task_tools = Path(env.get("CODETRIAL_TASK_TOOLS") or root / "target/task-tools")
    candidates = (
        [(configured, False)]
        if configured
        else [
            (str(task_tools.absolute() / "bin/python"), True),
            *(
                (name, False)
                for name in (
                    "python3",
                    "python3.15",
                    "python3.14",
                    "python3.13",
                    "python3.12",
                    "python3.11",
                )
            ),
            (sys.executable, False),
        ]
    )
    with tempfile.TemporaryDirectory() as empty:
        for name, needs_crypto in candidates:
            executable = shutil.which(name)
            if executable is None:
                continue
            check = "import sys; sys.exit(sys.version_info < (3, 11))"
            if needs_crypto:
                check = "import cryptography; " + check
            executable = os.path.abspath(executable)
            try:
                result = subprocess.run(
                    [executable, "-I", "-c", check],
                    cwd=empty,
                    env=env,
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                )
            except OSError:
                continue
            if result.returncode == 0:
                return executable
    return None


def entry_point(path, root, python=None):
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
        return (path, ["node", "--test", "--test-reporter=tap", str(root / path)])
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
        return (path, [python, str(runner), *flags, path] if python else [])
    return None


# The most of one source, or of scripts/test.sh, the run reads.
SOURCE_BYTES = 4 << 20
# A file a module pulls in: #[path = "..."] on a mod, or include!("...").
PATH_ATTRIBUTE = re.compile(
    r'#\[path\s*=\s*"([^"]+)"\s*\]|\binclude!\(\s*"([^"]+)"\s*\)'
)


def read_in_tree(path, real_root):
    """The text of `path`, at most SOURCE_BYTES of it, when it is a regular
    file inside `real_root`, the tree's real path; OSError otherwise.

    A tracked link can name /dev/zero, a FIFO or a file outside the tree: a
    whole read of the first never ends, an open of the second waits for a
    writer. Cargo and the shell follow a link, so one to a regular file in the
    tree is read; nothing else is, and no more of a file than any source
    here holds.
    """
    target = Path(os.path.realpath(str(path)))
    if real_root not in target.parents or not stat.S_ISREG(
        os.stat(str(target)).st_mode
    ):
        raise OSError(errno.EINVAL, "not a regular file in the tree")
    with open(str(target), "rb") as handle:
        return handle.read(SOURCE_BYTES).decode(errors="replace")


def compiled_in(root):
    """The files under tests/unit/ that a #[path] or include! chain from src/
    compiles in. Both are relative to the directory of the file naming them
    (for a #[path], outside an inline module).
    """
    found, queue = set(), sorted((root / "src").rglob("*.rs"))
    # Where the tree really is, for the targets of links to fall inside.
    real_root = Path(os.path.realpath(str(root)))
    while queue:
        source = queue.pop()
        try:
            text = read_in_tree(source, real_root)
        except OSError:
            continue
        for attribute, include in PATH_ATTRIBUTE.findall(text):
            named = source.parent / (attribute or include)
            resolved = Path(os.path.normpath(str(named)))
            if resolved not in found and resolved.is_file():
                found.add(resolved)
                queue.append(resolved)
    return {str(p.relative_to(root)) for p in found if root in p.parents}


@functools.lru_cache(maxsize=None)
def gate_text(root):
    """The text of scripts/test.sh in the tree at `root` and None, or None and
    the OSError that kept it from being read. Read once per tree: each phase
    has a tree of its own, and nothing changes the gate in it once the fixes
    are taken back, so every Python test file of a phase sees the same text."""
    # The change under review owns scripts/test.sh, so it is read with the
    # same guard as a source.
    real_root = Path(os.path.realpath(str(root)))
    try:
        return read_in_tree(root / "scripts" / "test.sh", real_root), None
    except OSError as error:
        return None, error


def isolated(path, root):
    """Whether the gate, scripts/test.sh, runs `path` with --processes."""
    gate, error = gate_text(root)
    if error is not None:
        print(
            "test-without-fix: cannot read scripts/test.sh ({}); {} runs"
            " without --processes".format(error.strerror, path),
            file=sys.stderr,
        )
        return False
    pattern = r"--processes\b[^\n]*[\"/]" + re.escape(path) + r"\b"
    return re.search(pattern, gate) is not None


def cargo_home(real, home):
    """A CARGO_HOME under `home` that links the caches of the real one and
    holds a copy of its config files, leaving out any that holds a secret."""
    scratch = home / ".cargo"
    scratch.mkdir()
    for name in CARGO_CACHES:
        if os.path.lexists(str(real / name)):
            (scratch / name).symlink_to(real / name)
    # The config, and the other top-level TOML files its include can name,
    # which cargo refuses to start without. Not credentials, nor the
    # install-tracking dotfiles, and only regular files.
    try:
        names = sorted(os.listdir(str(real)))
    except OSError:
        names = []
    for name in names:
        if name != "config" and (
            not name.endswith(".toml") or name.startswith((".", "credentials"))
        ):
            continue
        try:
            if not stat.S_ISREG(os.stat(str(real / name)).st_mode):
                continue
            text = (real / name).read_text(errors="replace")
        except OSError:
            continue
        # A registry token, or a user and password in a URL, such as an
        # authenticated [http] proxy's, which needs no scheme.
        if not (
            CONFIG_SECRET.search(text)
            or URL_CREDENTIALS.search(text)
            or CARGO_PROXY_CREDENTIALS.search(text)
        ):
            (scratch / name).write_text(text)
    return scratch


def test_env(env, home):
    """The allowlisted part of `env`, with `home` as HOME and the real
    toolchain kept."""
    real = Path(env.get("HOME") or Path.home())
    # An allowed name still goes when its value carries a credential, such as
    # a PATH or RUSTFLAGS entry that is a URL with a user in it.
    kept = {
        name: value
        for name, value in env.items()
        if (name in ALLOWED or name.startswith(ALLOWED_PREFIXES))
        and "PRIVATE KEY" not in value
        and not URL_CREDENTIALS.search(value)
        and not (name in PROXY_VARIABLES and "@" in value)
    }
    # Git reads neither the system config nor, with the scratch HOME and XDG
    # below, the caller's.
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


def writable(path):
    """Give the owner write permission on `path` and every directory under
    it, links left alone, so its entries can be removed. The caller has
    checked that `path` itself is a directory and no link: os.walk follows
    its root, though no link below it."""
    for directory, names, _ in os.walk(str(path)):
        for name in [""] + names:
            entry = os.path.join(directory, name)
            try:
                mode = os.lstat(entry).st_mode
                if stat.S_ISDIR(mode):
                    os.chmod(entry, stat.S_IMODE(mode) | stat.S_IRWXU)
            except OSError:
                pass


def remove(path):
    """Remove `path` as far as it goes. Best effort: a test can leave a
    directory nothing here can empty (a child that escaped the group kill
    still writing there), and a failure would lose the report or hide the
    caller's own error."""
    # A test can delete its tree and leave a link in its place, to a
    # directory outside the scratch one. Only the link goes: walking it
    # would make the target's directories writable.
    try:
        if not stat.S_ISDIR(os.lstat(str(path)).st_mode):
            os.unlink(str(path))
            return
    except OSError:
        return
    writable(path)
    shutil.rmtree(str(path), ignore_errors=True)


@contextmanager
def worktree(path, head):
    git("worktree", "add", "--detach", "--quiet", str(path), head)
    try:
        yield path
    finally:
        # A test can leave a directory git cannot empty (one it made
        # read-only). What git leaves goes by hand, and prune forgets the
        # worktree. The path may outlive this all the same, so no later
        # checkout reuses it.
        subprocess.run(
            ["git", "worktree", "remove", "--force", str(path)],
            capture_output=True,
        )
        if os.path.lexists(str(path)):
            remove(path)
            subprocess.run(["git", "worktree", "prune"], capture_output=True)


def phase_env(directory):
    home = directory / "home"
    temp = directory / "tmp"
    home.mkdir(parents=True)
    temp.mkdir()
    return dict(
        test_env(os.environ, home),
        CARGO_TARGET_DIR=str(directory / "target"),
        TMPDIR=str(temp),
    )


def run(command, cwd, timeout, env, gone=()):
    if not command:
        return (
            "runner-missing",
            "the test gate needs Python 3.11+; set PYTHON to a supported interpreter",
        )
    node_file = command[-1] if command[:2] == ["node", "--test"] else None

    # Its own process group, so a timeout also ends what the runner started
    # (test binaries, node children, pool workers) before the tree goes. The
    # output goes to files, not pipes: a child that started a session of its
    # own escapes the group kill, and would hold a pipe open past it. A test may
    # write any byte, and one that is not text must not cost the whole report.
    def capture():
        return tempfile.TemporaryFile("w+", errors="replace")

    with capture() as out, capture() as err:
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


def recheck(caught, directory, head, python, timeout):
    """Run the entries in `caught` again in a fresh checkout of `head` under
    `directory`, recording how each ran there under at_head."""
    try:
        env = phase_env(directory)
        # A path of its own: whatever outlived the unfixed tree cannot stop
        # this checkout. The commands name absolute paths, so each is built
        # again against this tree.
        with worktree(directory / "tree", head) as tree:
            for result in caught:
                entry = entry_point(result["files"][0], tree, python)
                if entry is None:
                    # What rooted the test in the unfixed tree is not there at
                    # the head, so this entry stays unconfirmed; the rest run.
                    result["at_head"] = "error"
                    result["head_tail"] = [
                        "no test entry point at the head for " + result["files"][0]
                    ]
                    continue
                at_head, output = run(entry[1], tree, timeout, env)
                if at_head == "passes-without-fix":
                    result["at_head"] = "passes"
                else:
                    result["at_head"] = at_head
                    result["outcome"] = "fails-at-head"
                    result["head_tail"] = output.splitlines()[-20:]
    except (OSError, subprocess.CalledProcessError) as err:
        # The base results stand; the entries the head never ran say so.
        reason = getattr(err, "stderr", None) or str(err)
        for result in caught:
            if "at_head" not in result:
                result["at_head"] = "error"
                result["head_tail"] = reason.strip().splitlines()[-20:]


def unfixed(report, directory, env, base, head, fixes, tests, python, timeout):
    """Run each entry point of `tests` in a checkout of `head` under
    `directory`, with every fix in `fixes` taken back to `base`, adding the
    results to `report`. CalledProcessError when git fails there."""
    with worktree(directory / "tree", head) as tree:
        # Every removal first, so a path that turns from a file into a
        # directory, or back, is free before its base side returns.
        added = [new for old, new in fixes if new and new != old]
        if added:
            git("--literal-pathspecs", "rm", "-q", "--", *added, cwd=tree)
        olds = [old for old, _ in fixes if old]
        if olds:
            git("--literal-pathspecs", "checkout", base, "--", *olds, cwd=tree)
        report["restored"] = [old or new for old, new in fixes]
        gone = {path for pair in fixes for path in pair if path}
        entries, unwired = {}, []
        wired = None
        for path in tests:
            entry = entry_point(path, tree, python)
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
            outcome, output = run(command, tree, timeout, env, gone)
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
        "env_dropped": [],
    }
    sources = [
        new
        for _, new in fixes
        if new and new.startswith("src/") and new.endswith(".rs")
    ]
    if sources:
        with_tests = files_holding(head, "#[test]", sources, top)
        report["not_isolated"] = [path for path in sources if path in with_tests]
    if not tests or not fixes:
        report["note"] = "no tests to run" if not tests else "no fix to remove"
        print(json.dumps(report, indent=2))
        return 0
    # Removed by hand once the report is out: a scratch directory that will
    # not go must not lose it.
    scratch = Path(tempfile.mkdtemp(prefix="without-fix-"))
    try:
        env = phase_env(scratch / "base")
        # Names only: a value may be the credential that kept it out. A name
        # the run sets itself (HOME, CARGO_HOME, CARGO_TARGET_DIR, TMPDIR) is
        # replaced, not dropped.
        report["env_dropped"] = sorted(set(os.environ) - set(env))
        python = gate_python(top, env)
        try:
            unfixed(
                report,
                scratch / "base",
                env,
                base,
                head,
                fixes,
                tests,
                python,
                args.timeout,
            )
        except subprocess.CalledProcessError as err:
            print("test-without-fix: " + err.stderr.strip(), file=sys.stderr)
            return 1
        # A failure counts only when the same entry passes with the fix.
        caught = [r for r in report["results"] if r["outcome"] == "fails-without-fix"]
        if caught:
            recheck(caught, scratch / "head", head, python, args.timeout)
        print(json.dumps(report, indent=2))
        return 0
    finally:
        remove(scratch)


if __name__ == "__main__":
    sys.exit(main())
