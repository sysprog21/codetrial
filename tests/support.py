"""What the Python suites share: the stubs they run and the workflow they read.

Not a test file. A suite says `import support`: scripts/run-python-tests.py puts
this directory on the path, and Python does for a suite run as a script.
"""

import functools
import importlib.util
import io
import os
import re
import shutil
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
WORKFLOW = ROOT / ".github/workflows/check.yml"
STUBS = ROOT / "tests/stubs"

# A scratch repository must not read the developer's git configuration, nor be
# redirected by a GIT_DIR or GIT_INDEX_FILE inherited from a hook.
GIT_ENV = {
    **{k: v for k, v in os.environ.items() if not k.startswith("GIT_")},
    "GIT_CONFIG_GLOBAL": "/dev/null",
    "GIT_CONFIG_SYSTEM": "/dev/null",
}
IDENTITY = ("-c", "user.name=t", "-c", "user.email=t@t")
COMMIT = " ".join(("git", *IDENTITY, "commit", "-q"))


def load(path):
    """A fresh copy of the script or suite at `path` as a module, by path
    because most of their names hold a hyphen."""
    spec = importlib.util.spec_from_file_location(
        Path(path).stem.replace("-", "_"), path
    )
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def git(cwd, *args):
    """git's stripped output in `cwd`, run as COMMIT runs it, under GIT_ENV."""
    return subprocess.run(
        ["git", *IDENTITY, *args],
        cwd=cwd,
        capture_output=True,
        text=True,
        env=GIT_ENV,
        check=True,
    ).stdout.strip()


def scratch_repo(path):
    """Make `path` a repository that names an author itself, for a script that
    commits there without IDENTITY."""
    git(path, "init", "-q")
    git(path, "config", "user.name", "Fixture")
    git(path, "config", "user.email", "fixture@example.org")


def commit_files(repo, files):
    """Write `files` (path to text) under `repo`, commit them all, and
    return the new commit's full hash."""
    for path, text in files.items():
        Path(repo, path).parent.mkdir(parents=True, exist_ok=True)
        Path(repo, path).write_text(text)
    git(repo, "add", ".")
    git(repo, "commit", "-qm", "commit")
    return git(repo, "rev-parse", "HEAD")


def sh(script, cwd):
    """Run `script` under sh in `cwd` with the isolated git environment."""
    return subprocess.run(
        ["sh", "-c", script],
        cwd=cwd,
        capture_output=True,
        text=True,
        env=GIT_ENV,
        check=False,
    )


# The tools a script under test needs from the system, and nothing else: a PATH
# that holds only these cannot reach whatever toolchain the machine has.
CHECKER_TOOLS = ("sh", "sed", "grep", "tr", "od", "dirname", "cat", "wc", "uname")


def link_system_tools(directory, names=CHECKER_TOOLS):
    """Symlink each named system tool into directory; return what is missing."""
    missing = []
    for name in names:
        found = shutil.which(name)
        if found is None:
            missing.append(name)
        else:
            (Path(directory) / name).symlink_to(found)
    return missing


def stub(name, interpreter=None):
    """The source of a fake executable kept under tests/stubs/.

    Files there rather than strings in a suite, so each is read, parsed and
    linted as the language it is written in: inside a Python string a shell stub
    doubled every backslash and reached neither `sh -n` nor shellcheck.
    `interpreter` replaces the shebang, for a stub that has to run under the
    suite's own Python.
    """
    text = (STUBS / name).read_text()
    if interpreter is not None:
        text = f"#!{interpreter}\n" + text.split("\n", 1)[1]
    return text


def write_executable(path, text, mode=0o755):
    """Write a stub a case will run, without this process ever holding it open.

    The runner runs cases on threads, and a file one thread has open for writing
    stays open in any process another thread forks until that process execs.
    Running the stub in that window fails with "Text file busy". `cp` writes it
    from a process of its own.
    """
    source = path.with_name(path.name + ".source")
    source.write_text(text)
    subprocess.run(["cp", str(source), str(path)], check=True)
    path.chmod(mode)


def quiet_meter(memory):
    """Keep a loaded memory.py's progress and summary lines out of the gate log.

    They are the tool's output, not the suite's. A module loaded per case owns
    its METER, so the cases the runner runs at once do not share the sink.
    """
    memory.METER.stream = io.StringIO()
    memory.METER.say = lambda text, err=False: print(text, file=memory.METER.out())


# The workflow is read as text, because the gate's Python has no YAML library.
# Each helper names what it could not find, so a reshaped workflow fails with
# the job or step it lost rather than an IndexError.
def section(text, start, end, what):
    if start not in text:
        raise AssertionError(f"{what} is no longer in the workflow")
    return text.split(start, 1)[1].split(end, 1)[0]


def function_source(text, name):
    """A whole shell function of a script, as the script defines it."""
    body = section(text, f"\n{name}()\n{{\n", "\n}\n", f"function {name}")
    return f"{name}()\n{{\n{body}\n}}\n"


@functools.cache
def workflow_text():
    return WORKFLOW.read_text()


def job(name, text=None):
    """The body of one job, up to the next job."""
    text = workflow_text() if text is None else text
    body = section(text, f"\n  {name}:\n", "\0", f"job {name}")
    following = re.search(r"\n  [a-z][a-z0-9_-]*:\n", body)
    return body[: following.start()] if following else body


def header(body, key):
    """The value of a job-level key, with continuation lines folded."""
    found = re.search(
        rf"^    {re.escape(key)}:(.*(?:\n(?:     |    - ).*)*)", body, re.M
    )
    if found is None:
        raise AssertionError(f"job no longer sets {key}")
    return " ".join(found[1].replace(">-", "").split())


def needs_of(body):
    # Job IDs cannot contain '#'. Drop comments before folding the list
    # so a commented-out dependency cannot satisfy a gate assertion.
    lines = (line.partition("#")[0].rstrip() for line in body.splitlines())
    needs = header("\n".join(line for line in lines if line), "needs")
    return set(re.findall(r"[a-zA-Z_][a-zA-Z0-9_-]*", needs))


def step(text, name):
    return section(text, f"      - name: {name}\n", "\n      - ", f"step {name}")


def run_block(text):
    """The script of the first `run: |` in text, dedented to its key's indent.

    Read from the text rather than assumed, since a workflow step and a
    composite action's step sit at different depths.
    """
    key = re.search(r"^( *)run: \|\n", text, re.M)
    if key is None:
        raise AssertionError("run block is no longer in the workflow")
    width = len(key[1]) + 2
    body = []
    for line in text[key.end() :].splitlines():
        if line and not line.startswith(" " * width):
            break
        body.append(line[width:])
    return "\n".join(body)


# The shell Actions runs a Linux step's `run:` with: `bash -e` when the step
# names none, and `bash -eo pipefail` for `shell: bash`. Any other value, a
# custom `bash -e {0}` included, is a KeyError, so a test cannot silently run
# a step under the wrong options.
ACTIONS_SHELLS = {
    None: ["bash", "-e"],
    "bash": ["bash", "--noprofile", "--norc", "-eo", "pipefail"],
}


def actions_shell(step):
    """The command line Actions runs step's `run: |` with, before `-c script`.

    Only a `shell:` of the step itself counts, at the column of its `run: |`
    or as the `- ` item's first key, so a line of the script, indented
    deeper, or an `env:` entry named `run` does not move it. Any value but
    `bash`, written as the workflows write it, is a KeyError. A job or
    workflow `defaults:` is not read; test_audit.py refuses one.
    """
    key = re.search(r"^( *)run: \|\n", step, re.M)
    if key is None:
        raise AssertionError("run block is no longer in the workflow")
    n = len(key[1])
    own = rf"^(?: {{{n}}}| {{{n - 2}}}- )shell:[ \t]*(.*?)(?:[ \t]+#.*)?$"
    named = re.search(own, step, re.M)
    return ACTIONS_SHELLS[named[1].strip("'\"") if named else None]


def run_check(**overrides):
    """Run the aggregate check with passing job results unless overridden."""
    aggregate = step(job("check"), "Require every gate lane and mutation shard")
    env = dict(
        os.environ,
        PREFLIGHT="success",
        GATES="success",
        WINDOWS="success",
        AUDIT="success",
        MACOS="success",
        MACOS_PLAN="success",
        MACOS_NEEDED="true",
        PLAN="success",
        MUTANTS="success",
        GITHUB_STEP_SUMMARY=os.devnull,
    )
    env.update(overrides)
    return subprocess.run(
        [*actions_shell(aggregate), "-c", run_block(aggregate)],
        env=env,
        capture_output=True,
        text=True,
    )
