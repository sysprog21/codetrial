"""Exercise CI lane selection without executing the expensive gate commands."""

import hashlib
import json
import os
import re
import shlex
import shutil
import signal
import subprocess
import sys
import tempfile
import time
import unittest
from collections import Counter
from pathlib import Path

import support


ROOT = support.ROOT
SCRIPT = ROOT / "scripts/test.sh"
BOOTSTRAP_PYTHON = 'python3() { [ "${2:-}" != "import cryptography" ]; }\n'
TRACE_SELECTED_PYTHON = (
    "PYTHON=${PYTHON:-}\n",
    'PYTHON=${PYTHON:-}\necho "selected:$PYTHON"\n',
)
# The events that start only the avatar job.
NOT_AVATAR = (
    "github.event_name != 'schedule' && github.event_name != 'workflow_dispatch'"
)


def write_probe_python(path, version, crypto):
    support.write_executable(
        path,
        f"""#!/bin/sh
echo "$@" >> "$0.log"
case "$2" in
    *sys.version_info*) exit {version} ;;
    "import cryptography") exit {crypto} ;;
    *) exit 1 ;;
esac
""",
    )


def gates_job():
    return support.job("gates")


def lanes():
    """Each lane's matrix entry, as a dict of its keys."""
    tail = support.section(gates_job(), "        include:\n", "\0", "matrix include")
    include = []
    for line in tail.splitlines():
        if not line.startswith("          "):
            break
        include.append(line)
    include = "\n".join(include)
    entries = {}
    for entry in include.split("          - ")[1:]:
        values = dict(re.findall(r"(\w+): (.+)", entry))
        entries[values["lane"]] = values
    return entries


def function_body(name):
    source = SCRIPT.read_text()
    return support.section(source, f"\n{name}()\n{{\n", "\n}\n", f"function {name}")


def condition(text, name):
    match = re.search(r"^        if: (.+)$", support.step(text, name), re.M)
    return match[1] if match else ""


def action_script(name):
    """The run script of a composite action under .github/actions."""
    return support.run_block((ROOT / f".github/actions/{name}/action.yml").read_text())


def stubbed(tmp, script, stubs):
    """A runner for script under bash -eo pipefail, the shell a composite
    `shell: bash` step gets, with stubs first on PATH.

    Each call takes the environment it adds and returns the lines the stubs
    logged to $CALLS. `timeout` is always stubbed to run its command, after
    the `-k DURATION` kill-after option when it is given.
    """
    bin_dir = Path(tmp) / "bin"
    bin_dir.mkdir()
    for name, body in {
        "timeout": 'if [ "$1" = -k ]; then shift 2; fi; shift; exec "$@"',
        **stubs,
    }.items():
        support.write_executable(bin_dir / name, f"#!/bin/sh\n{body}\n")
    calls = Path(tmp) / "calls"

    def run(**env):
        calls.write_text("")
        subprocess.run(
            ["bash", "-eo", "pipefail", "-c", script],
            env=os.environ
            | {
                "PATH": f"{bin_dir}{os.pathsep}{os.environ['PATH']}",
                "CALLS": str(calls),
            }
            | env,
            check=True,
            capture_output=True,
        )
        return calls.read_text().splitlines()

    return run


class TestGateLanes(unittest.TestCase):
    def run_lane(
        self,
        *args,
        fail="",
        extra_gate=False,
        skip="",
        ci=False,
        unset_cxx=False,
        replace=(),
        env=None,
        real_env_check=False,
    ):
        source = SCRIPT.read_text()
        named = env or {}
        env = {**os.environ, "CXX": "unused", **named}
        # Stand in a ready Python for the lookup, which would otherwise build the
        # instructor venv on a first run, and answer the packaging probe the
        # portable lane asks. A test naming PYTHON or CODETRIAL_TASK_TOOLS
        # (empty included) keeps the real lookup.
        if (
            "PYTHON" not in named
            and "CODETRIAL_TASK_TOOLS" not in named
            and sys.version_info >= (3, 11)
        ):
            env["PYTHON"] = sys.executable
            replace = (("\"$1\" -c 'import cryptography'", "true"), *replace)
        if not real_env_check:
            # The lane dispatch is under test here, not this machine's toolchain.
            replace = (
                ("env_check=$ROOT/scripts/env-check.sh", "env_check=true"),
                *replace,
            )
        for old, new in replace:
            self.assertEqual(source.count(old), 1, old)
            source = source.replace(old, new)
        # Keep the real dispatch and failure aggregation; substitute only the
        # gate payload so the test needs neither compilers nor downloaded assets.
        # Probes are not the tree's verdict, so the run must not leave a receipt.
        self.assertEqual(source.count("write_receipt()\n{\n"), 1)
        source = source.replace(
            "write_receipt()\n{\n", "write_receipt()\n{\n    return 0\n"
        )
        self.assertEqual(source.count('if "$@"; then'), 1)
        source = source.replace('if "$@"; then', 'if probe "$name"; then')
        source = source.replace(
            "gate()\n",
            """probe()
{
    echo "gate:$1"
    case " $PROBE_SKIP " in
        *" $1 "*) skip "$1" ;;
    esac
    case " $PROBE_FAIL " in
        *" $1 "*) return 1 ;;
    esac
}

gate()
""",
            1,
        )
        if extra_gate:
            source = source.replace("gate fmt ", "gate future-check true\ngate fmt ", 1)
        if unset_cxx:
            del env["CXX"]
        result = subprocess.run(
            ["sh", "-c", source, str(SCRIPT), *args],
            env={**env, "PROBE_FAIL": fail, "PROBE_SKIP": skip, "CI": str(ci).lower()},
            capture_output=True,
            text=True,
            check=False,
        )
        gates = [
            line[len("gate:") :]
            for line in result.stdout.splitlines()
            if line.startswith("gate:")
        ]
        return result, gates

    def run_browser_tests(self, root, tier, *, body=None, path=None, env=None):
        """Run test.sh's browser_tests on root, then print what it skipped."""
        body = function_body("browser_tests") if body is None else body
        script = (
            f"ROOT={shlex.quote(str(root))}\nskipped=\n"
            f"browser_tests() {{\n{body}\n}}\n"
            f'browser_tests {tier}\nstatus=$?\nprintf "%s" "$skipped"\nexit "$status"\n'
        )
        env = {**os.environ, "CI": "false", "BROWSER_SHARD": "", **(env or {})}
        if path:
            env["PATH"] = f"{path}{os.pathsep}{env['PATH']}"
        return subprocess.run(
            ["sh", "-c", script],
            env=env,
            capture_output=True,
            text=True,
            timeout=60,
            check=False,
        )

    def reported_skips(self, label, stderr):
        """What test.sh adds to its summary for a command printing stderr."""
        pattern = re.search(
            rf"with_reported_skips {label}\s*\\?\s*'([^']*)'", SCRIPT.read_text()
        )
        self.assertIsNotNone(pattern, label)
        with tempfile.TemporaryDirectory() as directory:
            log = Path(directory) / "stderr"
            log.write_text(stderr)
            script = (
                f"skipped=\nwith_reported_skips() {{\n"
                f"{function_body('with_reported_skips')}\n}}\n"
                f"with_reported_skips {label} {shlex.quote(pattern[1])} "
                f"sh -c 'cat \"$1\" >&2' - {shlex.quote(str(log))} 2>/dev/null\n"
                'printf "%s" "$skipped"\n'
            )
            result = subprocess.run(
                ["sh", "-c", script], capture_output=True, text=True, check=True
            )
        return [line.strip() for line in result.stdout.splitlines() if line.strip()]

    def test_probe_runs_leave_no_gate_receipt(self):
        # A run with substituted gates is not the tree's verdict; a receipt from
        # it would tell scripts/agent-closeout-check.py a pass nothing earned.
        folder = Path(
            subprocess.run(
                ["git", "rev-parse", "--git-common-dir"],
                cwd=ROOT,
                capture_output=True,
                text=True,
                check=True,
            ).stdout.strip()
        )
        folder = ROOT / folder / "codetrial-review" / "gate-receipts"
        before = {p.name: p.read_text() for p in folder.glob("*.json")}
        self.run_lane("rust")
        self.run_lane("portable", fail="fmt")
        self.assertEqual(before, {p.name: p.read_text() for p in folder.glob("*.json")})

    def test_parallel_lanes_cover_the_default_gate(self):
        names = list(lanes())
        self.assertEqual(set(names), {"rust", "portable", "browser"})
        self.assertIn("      fail-fast: false\n", gates_job())
        results = {lane: self.run_lane(lane) for lane in ("all", *names)}
        for result, gates in results.values():
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertGreater(len(gates), 0)
            self.assertEqual(len(gates), len(set(gates)))
        full, rust, portable, browser = (set(results[lane][1]) for lane in results)
        shared = {"fetch-vendor", "verify-vendor"}
        self.assertEqual(rust & portable, shared)
        self.assertEqual(
            rust - shared,
            {
                "clippy",
                "rustdoc",
                "workspace-lints",
                "cargo-test",
                "browser-server-tests",
                "cargo-deny",
                "desktop",
                "structure-unit-tests",
            },
        )
        self.assertEqual(rust & browser, shared)
        self.assertEqual(portable & browser, shared)
        self.assertEqual(browser - shared, {"browser-tests"})
        self.assertEqual(rust | portable | browser | {"cargo-audit"}, full)
        self.assertNotIn("cargo-audit", rust | portable | browser)
        self.assertEqual(self.run_lane()[1], results["all"][1])

    def test_every_python_suite_is_run_by_the_gate(self):
        # A suite no gate line names passes every run because it never runs:
        # three did, until a review traced a green gate back to its list.
        text = SCRIPT.read_text()
        missing = [
            path.name
            for path in sorted((ROOT / "tests").glob("test_*.py"))
            if f'"$ROOT/tests/{path.name}"' not in text
        ]
        self.assertEqual(missing, [])

    def test_new_gate_is_included_in_portable_lane(self):
        self.assertIn("future-check", self.run_lane("portable", extra_gate=True)[1])
        self.assertNotIn("future-check", self.run_lane("rust", extra_gate=True)[1])

    def test_a_missing_cargo_stops_a_rust_run_before_any_gate(self):
        # `gate` only records a failure and carries on, so the environment check
        # is a plain step: a machine with no toolchain must not first sit through
        # every gate that would each fail on the same missing tool.
        with tempfile.TemporaryDirectory() as tmp:
            self.assertEqual(support.link_system_tools(tmp), [])
            result, gates = self.run_lane(
                "rust", env={"PATH": tmp}, real_env_check=True
            )
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertEqual(gates, [])
        self.assertIn("cargo", result.stderr)
        self.assertNotIn("failed gates:", result.stderr)

    def test_the_pre_step_picks_a_profile_per_lane(self):
        for lane, ci, profile in (
            ("rust", False, "local-rust"),
            ("all", False, "local-rust"),
            ("rust", True, "ci-rust"),
            ("portable", True, "portable"),
            ("portable", False, "portable"),
            ("browser", False, "browser"),
        ):
            with self.subTest(lane=lane, ci=ci):
                self.assertEqual(
                    self.env_check_arguments(lane, ci),
                    f"--profile {profile} --will-provision\n",
                )

    def env_check_arguments(self, lane, ci):
        """What test.sh passes the checker, read off a stub that records it."""
        with tempfile.TemporaryDirectory() as tmp:
            checker = Path(tmp) / "env-check.sh"
            support.write_executable(
                checker, '#!/bin/sh\nprintf "%s\\n" "$*" >> "$OUT"\n'
            )
            out = Path(tmp) / "out"
            result, _ = self.run_lane(
                lane,
                ci=ci,
                env={"OUT": str(out)},
                replace=(("env_check=true", f"env_check={checker}"),),
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            # The report the gates read, then the JSON the receipt embeds.
            first, second = out.read_text().splitlines()
            self.assertEqual(second, f"{first} --format json")
            return first + "\n"

    def test_a_missing_optional_tool_skips_with_the_checkers_wording(self):
        report = (
            "skipped: ruff: installing it lints the Python under scripts/, "
            "tests/ and the skills\n"
            "skipped: cargo-deny: `cargo install cargo-deny` checks dependency "
            "licenses and sources"
        )
        script = "\n".join(
            [
                "ROOT=/nonexistent",
                'skip() { echo "skipping $1" >&2; }',
                f"env_report={shlex.quote(report)}",
                *(
                    f"{name}() {{\n{function_body(name)}\n}}"
                    for name in (
                        "env_absent",
                        "env_skip",
                        "ruff_gate",
                        "cargo_deny_gate",
                    )
                ),
                "ruff_gate; cargo_deny_gate",
                "env_absent dash && echo no-dash",
                "env_absent ruff && echo no-ruff",
            ]
        )
        result = subprocess.run(
            ["sh", "-c", script], capture_output=True, text=True, check=False
        )
        self.assertEqual(
            result.stderr.splitlines(),
            [
                "skipping ruff: installing it lints the Python under scripts/, "
                "tests/ and the skills",
                "skipping cargo-deny: `cargo install cargo-deny` checks "
                "dependency licenses and sources",
            ],
        )
        self.assertEqual(result.stdout.split(), ["no-ruff"])

    def test_every_absent_optional_tool_skips_with_its_original_wording(self):
        # The real checker's report, on a PATH with none of the optional tools,
        # fed to the real gate functions: what the gate printed before the
        # probes moved into scripts/env-check.sh, word for word.
        shell_scripts = (
            len(list(ROOT.glob("scripts/*.sh")))
            + len(list(ROOT.glob(".claude/skills/*/*.sh")))
            + len(list(ROOT.glob("tests/stubs/*/*.sh")))
        )
        with tempfile.TemporaryDirectory() as tmp:
            self.assertEqual(support.link_system_tools(tmp), [])
            bare = {"PATH": tmp, "HOME": tmp}
            report = subprocess.run(
                ["/bin/sh", str(ROOT / "scripts/env-check.sh"), "--profile", "browser"],
                env=bare,
                capture_output=True,
                text=True,
                check=False,
            ).stdout
            names = (
                "env_absent",
                "env_skip",
                "ruff_gate",
                "cargo_audit_gate",
                "cargo_deny_gate",
                "actionlint_gate",
                "shell_syntax",
            )
            script = "\n".join(
                [
                    f"ROOT={shlex.quote(str(ROOT))}",
                    'skip() { echo "skipping $1" >&2; }',
                    f"env_report={shlex.quote(report)}",
                    *(f"{name}() {{\n{function_body(name)}\n}}" for name in names),
                    "ruff_gate; cargo_audit_gate; cargo_deny_gate",
                    "actionlint_gate; shell_syntax",
                ]
            )
            result = subprocess.run(
                ["/bin/sh", "-c", script],
                env=bare,
                capture_output=True,
                text=True,
                check=False,
            )
        self.assertEqual(
            result.stderr.splitlines(),
            [
                "skipping ruff: installing it lints the Python under scripts/, "
                "tests/ and the skills",
                "skipping cargo-audit: `cargo install cargo-audit` audits the "
                "dependency tree",
                "skipping cargo-deny: `cargo install cargo-deny` checks "
                "dependency licenses and sources",
                "skipping actionlint: installing it, or docker, checks "
                ".github/workflows",
                f"skipping shellcheck: installing it checks what {shell_scripts} "
                "shell scripts mean, not just that they parse",
            ],
        )

    def test_failure_does_not_hide_later_gates(self):
        for lane, failures in (
            ("rust", "clippy cargo-test"),
            ("portable", "fmt indent"),
        ):
            with self.subTest(lane=lane):
                result, gates = self.run_lane(lane, fail=failures)
                self.assertEqual(result.returncode, 1)
                self.assertIn(f"failed gates: {failures}", result.stderr)
                self.assertIn(
                    "cargo-test" if lane == "rust" else "report-parity-fixtures", gates
                )

    def test_browser_suites_run_once_with_their_build_dependencies(self):
        selected = {}
        with tempfile.TemporaryDirectory() as directory:
            support.write_executable(
                Path(directory) / "node",
                "#!/bin/sh\nfor arg do\n"
                'case "$arg" in --test-timeout=*|--test-concurrency=*) ;; '
                '*.test.js) printf "%s\\n" "$arg" >&2 ;; esac\ndone\n',
            )
            for tier in ("server", "static"):
                result = self.run_browser_tests(ROOT, tier, path=directory)
                self.assertEqual(result.returncode, 0, result.stderr)
                selected[tier] = {Path(line) for line in result.stderr.splitlines()}
        suites = set((ROOT / "tests/browser").glob("*.test.js"))
        self.assertEqual(selected["server"] | selected["static"], suites)
        self.assertFalse(selected["server"] & selected["static"])
        self.assertTrue(selected["server"])
        for suite in suites:
            if "target/debug" in suite.read_text():
                self.assertIn(suite, selected["server"], suite.name)
        _, rust = self.run_lane("rust")
        self.assertLess(rust.index("cargo-test"), rust.index("browser-server-tests"))

    def test_ci_refuses_skipped_gates(self):
        for ci in (False, True):
            with self.subTest(ci=ci):
                result, _ = self.run_lane("rust", skip="clippy", ci=ci)
                self.assertEqual(result.returncode, 1 if ci else 0, result.stderr)
                self.assertIn("not checked by this run:", result.stderr)
                if ci:
                    self.assertIn("failed gates: skipped-gates", result.stderr)

    def test_check_requires_the_lanes_and_explains_every_mutation_skip(self):
        check = support.job("check")
        self.assertEqual(
            {
                "preflight",
                "gates",
                "audit",
                "plan-macos",
                "macos-scripts",
                "plan-mutants",
                "mutants",
                "windows-clippy",
            },
            support.needs_of(check),
        )
        self.assertIn(f"    if: ${{{{ !cancelled() && {NOT_AVATAR} }}}}\n", check)
        states = ("success", "failure", "cancelled", "skipped", "")
        # The lanes, windows clippy and audit are checked first, so one passing
        # mutation answer stands in for the rest.
        for lane in ("GATES", "AUDIT", "WINDOWS"):
            for state in states:
                with self.subTest(lane=lane, state=state):
                    status = support.run_check(**{lane: state}).returncode
                    self.assertEqual(status == 0, state == "success")
        # Preflight is skipped outside a pull request, which passes.
        for state in states:
            with self.subTest(lane="PREFLIGHT", state=state):
                status = support.run_check(PREFLIGHT=state).returncode
                self.assertEqual(status == 0, state in ("success", "skipped"))
        accepted = {
            # Shards ran and passed.
            ("success", "success"),
            # The plan found no mutants, so no shard started.
            ("success", "skipped"),
            # A push or a merge group plans nothing.
            ("skipped", "skipped"),
        }
        for plan in states:
            for mutants in states:
                with self.subTest(plan=plan, mutants=mutants):
                    status = support.run_check(PLAN=plan, MUTANTS=mutants).returncode
                    self.assertEqual(status == 0, (plan, mutants) in accepted)
        # No accepted macOS result may return early and mask a failed shard.
        for macos in ("success", "skipped", "abandoned", "cancelled"):
            with self.subTest(macos=macos):
                needed = "false" if macos == "skipped" else "true"
                done = support.run_check(
                    MACOS=macos, MACOS_NEEDED=needed, MUTANTS="failure"
                )
                self.assertEqual(done.returncode, 1)

        # A failed lane is named ahead of the mutation run it also spoiled.
        both = support.run_check(GATES="failure", MUTANTS="failure")
        self.assertIn("::error::gate lanes: failure", both.stdout + both.stderr)

    def test_audit_dispatches_events_and_stops_on_git_or_scan_errors(self):
        audit = support.job("audit")
        command = support.run_block(audit)
        self.assertIn("GROUP_BASE: ${{ github.event.merge_group.base_sha }}", audit)
        self.assertIn("fetch-depth: 2", audit)
        self.assertNotIn("Install cargo-audit", gates_job())
        parent = ["git:rev-parse HEAD^1"]
        group = ["git:cat-file -e group-base^{commit}"]
        fetch = "git:fetch --no-tags --depth=1 origin group-base"
        for event, fail, expected_status, expected_calls in (
            ("push", "", 0, ["python:scripts/audit.py"]),
            (
                "pull_request",
                "",
                0,
                parent + ["python:scripts/audit.py --base actual-parent"],
            ),
            (
                "merge_group",
                "",
                0,
                group + ["python:scripts/audit.py --base group-base"],
            ),
            (
                "merge_group",
                "missing-base",
                0,
                group + [fetch, "python:scripts/audit.py --base group-base"],
            ),
            ("merge_group", "fetch", 1, group + [fetch]),
            ("pull_request", "rev-parse", 1, parent),
            ("push", "scan", 2, ["python:scripts/audit.py"]),
            ("unknown", "", 2, []),
        ):
            with self.subTest(event=event, fail=fail):
                with tempfile.TemporaryDirectory() as directory:
                    root = Path(directory)
                    support.write_executable(
                        root / "git",
                        """#!/bin/sh
printf 'git:%s\\n' "$*" >> "$CALLS"
case "$1" in
    rev-parse) [ "$FAIL" != rev-parse ] || exit 1; echo actual-parent ;;
    cat-file) [ "$FAIL" != missing-base ] && [ "$FAIL" != fetch ] ;;
    fetch) [ "$FAIL" != fetch ] ;;
    *) exit 99 ;;
esac
""",
                    )
                    support.write_executable(
                        root / "python3",
                        """#!/bin/sh
printf 'python:%s\\n' "$*" >> "$CALLS"
[ "$FAIL" != scan ] || exit 2
""",
                    )
                    result = subprocess.run(
                        ["bash", "-eo", "pipefail", "-c", command],
                        cwd=root,
                        env={
                            **os.environ,
                            "PATH": str(root) + os.pathsep + os.environ["PATH"],
                            "CALLS": str(root / "calls"),
                            "EVENT": event,
                            "FAIL": fail,
                            "GROUP_BASE": "group-base",
                        },
                        capture_output=True,
                        text=True,
                        timeout=60,
                    )
                    self.assertEqual(result.returncode, expected_status, result.stderr)
                    calls = (
                        (root / "calls").read_text().splitlines()
                        if (root / "calls").exists()
                        else []
                    )
                    self.assertEqual(calls, expected_calls)

    def shard(self, seconds, count, names=None):
        """The names browser-shards.py puts in each of count slices."""
        with tempfile.TemporaryDirectory() as directory:
            names = names or sorted(seconds)
            for name in names:
                (Path(directory) / name).write_text("")
            record = Path(directory) / "durations.json"
            if seconds is not None:
                record.write_text(json.dumps(seconds))
            slices = []
            for index in range(1, count + 1):
                result = subprocess.run(
                    [
                        sys.executable,
                        str(ROOT / "scripts/browser-shards.py"),
                        f"{index}/{count}",
                        str(record),
                        *(str(Path(directory) / name) for name in names),
                    ],
                    capture_output=True,
                    text=True,
                    check=False,
                )
                self.assertEqual(result.returncode, 0, result.stderr)
                slices.append([Path(line).name for line in result.stdout.split()])
        return slices

    def test_browser_shards_follow_recorded_time(self):
        slices = self.shard({"a": 9, "b": 1, "c": 1}, 2)
        self.assertEqual(sorted(slices), [["a"], ["b", "c"]])

    def test_browser_shards_model_the_order_node_starts_files_in(self):
        # Two files run at once, taken in name order. Evening out the totals
        # gives a, c, d against b, e, whose slowest slice takes 3; a, b, c
        # against d, e takes 2.
        slices = self.shard({"a": 1, "b": 1, "c": 1, "d": 2, "e": 2}, 2)
        self.assertEqual(sorted(slices), [["a", "b", "c"], ["d", "e"]])

    def test_browser_shards_count_an_unrecorded_suite_as_one_second(self):
        named = self.shard({"a": 9, "b": 1, "c": 1, "d": 1}, 2)
        self.assertEqual(self.shard({"a": 9}, 2, names=list("abcd")), named)

    def test_browser_shards_run_without_a_record(self):
        slices = self.shard(None, 2, names=list("abcd"))
        self.assertEqual(sorted(sum(slices, [])), list("abcd"))
        self.assertTrue(all(slices))

    def test_browser_shards_ignore_the_order_of_their_arguments(self):
        seconds = {"a": 1, "b": 1, "c": 1, "d": 2, "e": 2}
        self.assertEqual(
            self.shard(seconds, 2), self.shard(seconds, 2, names=list("ecadb"))
        )

    def test_browser_shards_leave_no_slice_empty(self):
        # Putting two files in one slice would cost no time, since two run at
        # once, but an empty slice fails the lane.
        slices = self.shard({"a": 5, "b": 5, "c": 5}, 3)
        self.assertEqual(sorted(slices), [["a"], ["b"], ["c"]])

    @unittest.skipUnless(shutil.which("node"), "node is not installed")
    def test_browser_timings_report_each_whole_suite(self):
        # The hook is what a sum of the tests alone would miss.
        suite = (
            'import test, { before } from "node:test";\n'
            "before(() => new Promise((done) => setTimeout(done, 400)));\n"
            'test("quick", () => {});\n'
        )
        with tempfile.TemporaryDirectory() as directory:
            names = ["a.test.mjs", "b.test.mjs"]
            for name in names:
                (Path(directory) / name).write_text(suite)
            # A suite its hook cuts short has no time worth recording.
            (Path(directory) / "c.test.mjs").write_text(
                'import test, { before } from "node:test";'
                'before(() => { throw new Error("no browser"); });'
                'test("never runs", () => {});'
            )
            reporter = ROOT / "scripts/browser-timing-reporter.mjs"
            copy = Path(directory) / "browser-times.log"
            # The same reporter twice, as scripts/test.sh passes it when
            # BROWSER_TIMES names a file: one copy for the file, one for stdout.
            result = subprocess.run(
                [
                    "node",
                    "--test",
                    f"--test-reporter={reporter.as_uri()}",
                    f"--test-reporter-destination={copy}",
                    f"--test-reporter={reporter.as_uri()}",
                    "--test-reporter-destination=stdout",
                    *(str(Path(directory) / name) for name in [*names, "c.test.mjs"]),
                ],
                capture_output=True,
                text=True,
                timeout=60,
                check=False,
            )
            copied = copy.read_text()
        self.assertEqual(result.returncode, 1, result.stderr)
        # The file holds the lines stdout does, and is not empty.
        self.assertNotEqual(copied, "")
        self.assertEqual(copied, result.stdout)
        lines = [line.split() for line in result.stdout.splitlines()]
        self.assertEqual(sorted(line[2] for line in lines), names)
        for marker, seconds, _ in lines:
            self.assertEqual(marker, "browser-time")
            self.assertGreaterEqual(float(seconds), 0.4)

    def test_browser_durations_take_the_median_over_ci_logs(self):
        prefix = "gates (browser 1/3)\tRun gates\t2026-12-05T00:00:00Z "
        log = "".join(
            f"{prefix}browser-time {seconds} {name}\n"
            for name, seconds in (
                ("lobby.test.js", "10.0"),
                ("lobby.test.js", "90.0"),
                ("lobby.test.js", "12.0"),
                ("account.test.js", "1.26"),
                ("no-such-suite.test.js", "5.0"),
            )
        )
        result = self.rebuild_durations(
            log + f"{prefix}a test that mentions browser-time 3\n",
            suites=("lobby.test.js", "account.test.js"),
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        # A quick suite is left out, as is one that has since been removed.
        self.assertEqual(json.loads(result.stdout), {"lobby.test.js": 12.0})

    def rebuild_durations(self, log, suites, record=None):
        """Run the script in a tree holding only these suites and this record."""
        with tempfile.TemporaryDirectory() as directory:
            tree = Path(directory)
            (tree / "scripts").mkdir()
            (tree / "tests/browser").mkdir(parents=True)
            script = tree / "scripts/browser-durations.py"
            shutil.copy(ROOT / "scripts/browser-durations.py", script)
            for name in suites:
                (tree / "tests/browser" / name).touch()
            if record is not None:
                path = tree / "tests/browser/durations.json"
                path.write_text(json.dumps(record))
            return subprocess.run(
                [sys.executable, str(script)],
                input=log,
                capture_output=True,
                text=True,
                check=False,
            )

    def test_browser_durations_keep_what_a_partial_log_leaves_out(self):
        result = self.rebuild_durations(
            "browser-time 20.0 lobby.test.js\nbrowser-time 1.0 history.test.js\n",
            suites=("lobby.test.js", "history.test.js", "account.test.js"),
            record={
                "account.test.js": 30.0,
                "history.test.js": 40.0,
                "lobby.test.js": 10.0,
                "removed.test.js": 50.0,
            },
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        # Reported as quick goes, unreported stays, and a deleted suite goes.
        self.assertEqual(
            json.loads(result.stdout),
            {"account.test.js": 30.0, "lobby.test.js": 20.0},
        )
        self.assertIn("no time for account.test.js, keeping 30.0", result.stderr)

    def test_browser_durations_name_existing_suites(self):
        record = json.loads((ROOT / "tests/browser/durations.json").read_text())
        suites = ROOT / "tests/browser"
        self.assertEqual([n for n in record if not (suites / n).is_file()], [])

    def test_browser_durations_refuse_a_log_without_timings(self):
        result = subprocess.run(
            [sys.executable, str(ROOT / "scripts/browser-durations.py")],
            input="nothing to see\n",
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(result.returncode, 1)
        self.assertEqual(result.stdout, "")

    def test_only_a_sharded_run_reports_suite_times(self):
        with tempfile.TemporaryDirectory() as directory:
            support.write_executable(
                Path(directory) / "node",
                '#!/bin/sh\nprintf "%s\\n" "$@" >&2\n',
            )
            for shard, expected in (("1/3", True), ("", False)):
                with self.subTest(shard=shard):
                    result = self.run_browser_tests(
                        ROOT,
                        "static",
                        path=directory,
                        env={"BROWSER_SHARD": shard},
                    )
                    self.assertEqual(result.returncode, 0, result.stderr)
                    self.assertEqual(
                        "browser-timing-reporter.mjs" in result.stderr, expected
                    )

    def test_a_sharded_run_can_copy_suite_times_to_a_file(self):
        with tempfile.TemporaryDirectory() as directory:
            support.write_executable(
                Path(directory) / "node",
                '#!/bin/sh\nprintf "%s\\n" "$@" >&2\n',
            )
            times = Path(directory) / "browser-times.log"
            for given, expected in ((str(times), True), ("", False)):
                with self.subTest(given=given):
                    result = self.run_browser_tests(
                        ROOT,
                        "static",
                        path=directory,
                        env={"BROWSER_SHARD": "1/3", "BROWSER_TIMES": given},
                    )
                    self.assertEqual(result.returncode, 0, result.stderr)
                    self.assertEqual(
                        f"--test-reporter-destination={times}" in result.stderr,
                        expected,
                    )
                    # The log keeps its lines either way.
                    self.assertIn("--test-reporter-destination=stdout", result.stderr)

    def check_durations(self, log, suites, record=None):
        """Run --check on this log in a tree holding only these suites."""
        with tempfile.TemporaryDirectory() as directory:
            tree = Path(directory)
            (tree / "scripts").mkdir()
            (tree / "tests/browser").mkdir(parents=True)
            script = tree / "scripts/browser-durations.py"
            shutil.copy(ROOT / "scripts/browser-durations.py", script)
            for name in suites:
                (tree / "tests/browser" / name).touch()
            if record is not None:
                (tree / "tests/browser/durations.json").write_text(json.dumps(record))
            (tree / "times.log").write_text(log)
            return subprocess.run(
                [sys.executable, str(script), "--check", str(tree / "times.log")],
                capture_output=True,
                text=True,
                check=False,
            )

    def test_browser_durations_warn_about_a_stale_record(self):
        result = self.check_durations(
            "browser-time 12.50 new.test.js\n"
            "browser-time 10.00 borderline.test.js\n"
            "browser-time 4.99 quick.test.js\n"
            "browser-time 16.01 slower.test.js\n"
            "browser-time 16.00 steady.test.js\n"
            "browser-time 1.00 faster.test.js\n"
            "browser-time 30.00 removed.test.js\n",
            suites=(
                "new.test.js",
                "borderline.test.js",
                "quick.test.js",
                "slower.test.js",
                "steady.test.js",
                "faster.test.js",
            ),
            record={
                "slower.test.js": 8.0,
                "steady.test.js": 8.0,
                "faster.test.js": 9.0,
            },
        )
        # A suite that got quicker (faster.test.js) is not reported, and a time
        # of exactly twice the record (steady.test.js) is not a warning.
        # slower.test.js and steady.test.js are recorded at 8.0, unlike the
        # 5.0 of a suite the record leaves out, so a check against the wrong
        # baseline would show here.
        # A warning is a report: the job it runs in stays green.
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(
            result.stdout.splitlines(),
            [
                "::warning::new.test.js took 12.50s but "
                "tests/browser/durations.json does not name it",
                "::warning::slower.test.js took 16.01s but "
                "tests/browser/durations.json records 8.0s",
            ],
        )

    def test_browser_durations_check_the_median_of_a_log(self):
        result = self.check_durations(
            "browser-time 6.0 lobby.test.js\n"
            "browser-time 7.0 lobby.test.js\n"
            "browser-time 90.0 lobby.test.js\n",
            suites=("lobby.test.js",),
            record={"lobby.test.js": 5.0},
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout, "")

    def test_browser_durations_refresh_and_check_agree_on_repeated_lines(self):
        log = (
            "browser-time 6.0 lobby.test.js\n"
            "browser-time 7.0 lobby.test.js\n"
            "browser-time 90.0 lobby.test.js\n"
        )
        rebuilt = self.rebuild_durations(log, suites=("lobby.test.js",))
        self.assertEqual(json.loads(rebuilt.stdout), {"lobby.test.js": 7.0})
        # The same 7.0 is what the check compares: it is over twice 3.4.
        checked = self.check_durations(
            log, suites=("lobby.test.js",), record={"lobby.test.js": 3.4}
        )
        self.assertEqual(
            checked.stdout.splitlines(),
            [
                "::warning::lobby.test.js took 7.00s but "
                "tests/browser/durations.json records 3.4s"
            ],
        )

    def test_browser_durations_check_counts_every_suite_as_unrecorded_without_a_record(
        self,
    ):
        result = self.check_durations(
            "browser-time 12.00 new.test.js\nbrowser-time 10.00 steady.test.js\n",
            suites=("new.test.js", "steady.test.js"),
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(
            result.stdout.splitlines(),
            [
                "::warning::new.test.js took 12.00s but "
                "tests/browser/durations.json does not name it"
            ],
        )

    def test_browser_durations_refuse_a_command_line_they_do_not_know(self):
        for arguments in (["--check"], ["--check", "a.log", "b.log"], ["--other"]):
            with self.subTest(arguments=arguments):
                result = subprocess.run(
                    [
                        sys.executable,
                        str(ROOT / "scripts/browser-durations.py"),
                        *arguments,
                    ],
                    capture_output=True,
                    text=True,
                    check=False,
                )
                self.assertEqual(result.returncode, 2)
                self.assertIn("browser-durations.py --check LOG", result.stderr)
                self.assertEqual(result.stdout, "")

    def test_browser_durations_check_names_a_log_that_is_missing(self):
        result = subprocess.run(
            [
                sys.executable,
                str(ROOT / "scripts/browser-durations.py"),
                "--check",
                "gone.log",
            ],
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(result.returncode, 1)
        self.assertEqual(result.stderr, "gone.log does not exist; the gates write it\n")

    def test_browser_durations_check_refuses_a_log_without_timings(self):
        result = self.check_durations(
            "nothing to see\n", suites=("lobby.test.js",), record={}
        )
        self.assertEqual(result.returncode, 1)
        self.assertEqual(result.stdout, "")

    def refresh_tree(self, base, gh_body, *, rebuild=None):
        """Lay out a tree, a scratch directory and a stand-in `gh`.

        Returns the tree, the scratch directory (TMPDIR, which the script must
        leave empty), the record and the environment to run the script in. The
        stand-in writes each command line it gets to `calls` under `base`.
        """
        tree, scratch, bin_dir = base / "tree", base / "tmp", base / "bin"
        for folder in (tree / "scripts", tree / "tests/browser", scratch, bin_dir):
            folder.mkdir(parents=True)
        shutil.copy(
            ROOT / "scripts/refresh-browser-durations.sh",
            tree / "scripts/refresh-browser-durations.sh",
        )
        if rebuild is None:
            shutil.copy(
                ROOT / "scripts/browser-durations.py",
                tree / "scripts/browser-durations.py",
            )
        else:
            (tree / "scripts/browser-durations.py").write_text(rebuild)
        (tree / "tests/browser/lobby.test.js").touch()
        record = tree / "tests/browser/durations.json"
        record.write_text('{"old": 1.0}')
        calls = shlex.quote(str(base / "calls"))
        support.write_executable(
            bin_dir / "gh",
            f'#!/bin/sh\nprintf "%s\\n" "$*" >> {calls}\n{gh_body}\n',
        )
        env = {
            **os.environ,
            "PATH": f"{bin_dir}{os.pathsep}{os.environ['PATH']}",
            "TMPDIR": str(scratch),
        }
        return tree, scratch, record, env

    def refresh_durations(self, *arguments, failing=None, line=None, unreadable=False):
        """Run the refresh script against a stand-in `gh`; return what it left.

        Each run id prints its own time (10.00 for 101, 30.00 for 102), so the
        median, 20.0, shows that every fetched log reached the rebuild.
        `unreadable` leaves a log that `cat` cannot read after the others.
        """
        with tempfile.TemporaryDirectory() as directory:
            tree, scratch, record, env = self.refresh_tree(
                Path(directory),
                'case $2 in list) printf "%s\\n" 101 102 ;; '
                'view) [ "$3" = "$FAILING" ] && exit 1; '
                'if [ -n "$LOGLINE" ]; then echo "$LOGLINE"; else '
                "case $3 in 101) t=10.00 ;; *) t=30.00 ;; esac; "
                'echo "job step stamp browser-time $t lobby.test.js"; fi; '
                '[ -z "$UNREADABLE" ] || for d in "$TMPDIR"/browser-durations.*; do '
                'mkdir -p "$d/zzz.log"; done ;; esac',
            )
            result = subprocess.run(
                [
                    "sh",
                    str(tree / "scripts/refresh-browser-durations.sh"),
                    *arguments,
                ],
                cwd=tree,
                env={
                    **env,
                    "FAILING": failing or "",
                    "LOGLINE": line or "",
                    "UNREADABLE": "1" if unreadable else "",
                },
                capture_output=True,
                text=True,
                check=False,
            )
            calls = Path(directory) / "calls"
            return (
                result,
                calls.read_text().splitlines() if calls.exists() else [],
                json.loads(record.read_text()),
                sorted(path.name for path in scratch.iterdir()),
                sorted(path.name for path in tree.iterdir()),
                sorted(path.name for path in (tree / "tests/browser").iterdir()),
            )

    def refresh_durations_interrupted(self, hold, sig, *, group=True):
        """Stop the refresh script with a signal while it holds at `hold`.

        With `group`, the whole process group gets the signal, as a Ctrl-C does.
        Without it only the shell does, as `timeout --foreground` signals
        it, and the stand-in `gh` finishes normally.
        """
        with tempfile.TemporaryDirectory() as directory:
            base = Path(directory)
            reached = base / "reached"
            hang = f"touch {shlex.quote(str(reached))}; sleep 30"
            if not group:
                hang = f"touch {shlex.quote(str(reached))}; sleep 1"
            line = "job step stamp browser-time 20.00 lobby.test.js"
            # The rebuild step: stands in for scripts/browser-durations.py.
            rebuild = (
                "import pathlib, time\n"
                f"pathlib.Path({str(reached)!r}).touch()\n"
                "time.sleep(30)\n"
            )
            tree, scratch, record, env = self.refresh_tree(
                base,
                'case $2 in list) printf "%s\\n" 101 ;; '
                f'view) {hang if hold == "fetch" else ":"}; echo "{line}" ;; esac',
                rebuild=rebuild,
            )
            # A shell started with a signal ignored, as under `nohup` or a
            # script's `&`, cannot trap it, so the signals are reset first.
            process = subprocess.Popen(
                [
                    sys.executable,
                    "-c",
                    "import os, signal, sys\n"
                    "for sig in (signal.SIGHUP, signal.SIGINT, signal.SIGTERM):\n"
                    "    signal.signal(sig, signal.SIG_DFL)\n"
                    "os.execvp(sys.argv[1], sys.argv[1:])",
                    "sh",
                    str(tree / "scripts/refresh-browser-durations.sh"),
                ],
                cwd=tree,
                env=env,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                start_new_session=True,
            )
            try:
                deadline = time.monotonic() + 20
                while not reached.exists() and time.monotonic() < deadline:
                    time.sleep(0.05)
                self.assertTrue(reached.exists(), "the script never reached " + hold)
                if group:
                    os.killpg(process.pid, sig)
                else:
                    os.kill(process.pid, sig)
                process.wait(timeout=20)
            finally:
                # A hung stand-in outlives the temporary directory otherwise.
                try:
                    os.killpg(process.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
            return (
                process.returncode,
                json.loads(record.read_text()),
                sorted(path.name for path in scratch.iterdir()),
                sorted(path.name for path in (tree / "tests/browser").iterdir()),
            )

    def test_refresh_browser_durations_cleans_up_when_interrupted(self):
        # dash, which is /bin/sh on Debian and Ubuntu, runs no EXIT trap for a
        # signal, so each signal has to make the shell exit.
        for hold in ("fetch", "rebuild"):
            for sig in (signal.SIGHUP, signal.SIGINT, signal.SIGTERM):
                with self.subTest(hold=hold, sig=sig.name):
                    status, record, scratch, browser = (
                        self.refresh_durations_interrupted(hold, sig)
                    )
                    self.assertNotEqual(status, 0)
                    self.assertEqual(record, {"old": 1.0})
                    self.assertEqual(scratch, [])
                    self.assertEqual(browser, ["durations.json", "lobby.test.js"])

    def test_refresh_browser_durations_stops_when_only_the_shell_is_signaled(self):
        # The handler must end the script, not return to the next command.
        for sig, status in (
            (signal.SIGHUP, 129),
            (signal.SIGINT, 130),
            (signal.SIGTERM, 143),
        ):
            with self.subTest(sig=sig.name):
                got, record, scratch, browser = self.refresh_durations_interrupted(
                    "fetch", sig, group=False
                )
                self.assertEqual(got, status)
                self.assertEqual(record, {"old": 1.0})
                self.assertEqual(scratch, [])
                self.assertEqual(browser, ["durations.json", "lobby.test.js"])

    def test_refresh_browser_durations_replaces_the_record(self):
        result, _, record, scratch, tree, browser = self.refresh_durations()
        self.assertEqual(result.returncode, 0, result.stderr)
        # The median of 10.00 and 30.00: both fetched logs reached the rebuild.
        self.assertEqual(record, {"lobby.test.js": 20.0})
        self.assertEqual((scratch, tree), ([], ["scripts", "tests"]))
        # No staged copy of the record is left beside it either.
        self.assertEqual(browser, ["durations.json", "lobby.test.js"])

    def test_refresh_browser_durations_keeps_the_record_after_a_failure(self):
        # A fetch that fails, a rebuild that fails once the logs are in, and a
        # log that cannot be read after valid timings went through.
        for given in (
            {"failing": "102"},
            {"line": "nothing to see"},
            {"unreadable": True},
        ):
            with self.subTest(**given):
                result, _, record, scratch, tree, browser = self.refresh_durations(
                    **given
                )
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(record, {"old": 1.0})
                self.assertEqual((scratch, tree), ([], ["scripts", "tests"]))
                # No staged copy of the record is left beside it either.
                self.assertEqual(browser, ["durations.json", "lobby.test.js"])

    def test_refresh_browser_durations_reads_successful_push_runs_of_main(self):
        # Runs of a pull request, or ones that failed, would skew the record.
        for arguments, limit in (((), "5"), (("2",), "2"), (("99",), "99")):
            with self.subTest(arguments=arguments):
                result, calls, *_ = self.refresh_durations(*arguments)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(
                    calls,
                    [
                        "run list --workflow check.yml --branch main --event push "
                        f"--status success --limit {limit} --json databaseId "
                        "-q .[].databaseId",
                        "run view 101 --log",
                        "run view 102 --log",
                    ],
                )

    def test_refresh_browser_durations_refuses_a_run_count_out_of_range(self):
        for runs in ("0", "100", "x"):
            with self.subTest(runs=runs):
                result, calls, record, scratch, *_ = self.refresh_durations(runs)
                self.assertEqual(result.returncode, 2)
                self.assertEqual(result.stderr, "RUNS must be 1..99\n")
                self.assertEqual(calls, [])
                self.assertEqual(record, {"old": 1.0})
                self.assertEqual(scratch, [])

    def test_browser_shards_assume_the_concurrency_node_is_given(self):
        script = (ROOT / "scripts/browser-shards.py").read_text()
        width = re.search(r"^WIDTH = (\d+)$", script, re.M)[1]
        given = re.findall(r"--test-concurrency=(\d+)", function_body("browser_tests"))
        self.assertEqual(set(given), {width})

    def test_browser_shards_partition_the_static_suites(self):
        with tempfile.TemporaryDirectory() as directory:
            support.write_executable(
                Path(directory) / "node",
                "#!/bin/sh\nfor arg do\n"
                'case "$arg" in *.test.js) printf "%s\\n" "$arg" >&2 ;; esac\ndone\n',
            )
            # Read the deployed matrix so an omitted, duplicated or invalid
            # slice cannot leave CI green with part of the suite untested.
            shards = re.findall(r"^            shard: (.+)$", gates_job(), re.M)
            count = len(shards)
            self.assertEqual(
                sorted(shards), sorted(f"{i}/{count}" for i in range(1, count + 1))
            )
            self.assertGreater(count, 1)
            suites = sorted((ROOT / "tests/browser").glob("*.test.js"))
            expected = Counter(
                suite for suite in suites if suite.name != "face-detector.test.js"
            )
            self.assertTrue(expected)
            ran = Counter()
            for shard in shards:
                result = self.run_browser_tests(
                    ROOT, "static", path=directory, env={"BROWSER_SHARD": shard}
                )
                self.assertEqual(result.returncode, 0, result.stderr)
                selected = [Path(line) for line in result.stderr.splitlines()]
                self.assertTrue(selected, shard)
                ran.update(selected)
            # A Counter, not a set: a suite run twice must not look like once.
            self.assertEqual(ran, expected)
            full = self.run_browser_tests(ROOT, "static", path=directory)
            self.assertEqual(
                Counter(Path(line) for line in full.stderr.splitlines()), expected
            )
            for bad in (f"{count + 1}/{count}", f"0/{count}", "x"):
                refused = self.run_browser_tests(
                    ROOT, "static", path=directory, env={"BROWSER_SHARD": bad}
                )
                self.assertNotEqual(refused.returncode, 0, bad)

    def test_publishing_waits_on_the_lanes_not_on_check(self):
        # A push skips the mutation jobs `check` waits on, and the default
        # `success()` would carry that skip through `check` to the release.
        # The builds start beside the lanes and only the release waits on both,
        # so nothing is published from a commit a lane rejected.
        self.assertNotIn("    needs:", support.job("build"))
        self.assertEqual(
            {
                "gates",
                "audit",
                "build",
                "plan-macos",
                "macos-scripts",
                "windows-clippy",
            },
            support.needs_of(support.job("release")),
        )

    def test_each_lane_has_a_bounded_job(self):
        timeouts = {lane: int(entry["timeout"]) for lane, entry in lanes().items()}
        self.assertIn("    timeout-minutes: ${{ matrix.timeout }}\n", gates_job())
        self.assertLess(timeouts["browser"], timeouts["rust"])
        self.assertLess(timeouts["portable"], timeouts["rust"])

    def test_browser_runner_bounds_concurrent_files(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            tests = root / "tests/browser"
            tests.mkdir(parents=True)
            # Three simultaneous browsers on a two-core runner steal time from
            # each other. The first two files wait for a peer to be active at
            # once, proving the files really overlap, and every file fails if
            # all three are ever active together.
            for index in range(3):
                overlap = (
                    "    const deadline = Date.now() + 2000;\n"
                    "    while (active() < 2 && Date.now() < deadline) await sleep(20);\n"
                    "    assert.ok(active() >= 2, 'files never ran together');\n"
                    if index < 2
                    else ""
                )
                (tests / f"parallel-{index}.test.js").write_text(
                    'const { test } = require("node:test");\n'
                    'const fs = require("node:fs");\n'
                    'const assert = require("node:assert/strict");\n'
                    f"const marker = {str(root / f'active-{index}')!r};\n"
                    f"const root = {str(root)!r};\n"
                    "const active = () => fs.readdirSync(root)\n"
                    '  .filter(n => n.startsWith("active-")).length;\n'
                    "const sleep = ms => new Promise(r => setTimeout(r, ms));\n"
                    'test("bounded workers", async () => {\n'
                    '  fs.writeFileSync(marker, "");\n'
                    "  try {\n" + overlap + "    await sleep(300);\n"
                    "    assert.ok(active() <= 2, 'more than two files ran together');\n"
                    "  } finally { fs.unlinkSync(marker); }\n"
                    "});\n"
                )
            result = self.run_browser_tests(root, "static")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("tests 3", result.stdout)

    def test_release_builds_share_verified_assets_and_pinned_rust(self):
        action = (ROOT / ".github/actions/prepare-vendor/action.yml").read_text()
        self.assertLess(action.index("restore-vendor"), action.index("fetch-vendor.sh"))
        self.assertLess(
            action.index("fetch-vendor.sh"), action.index("verify-vendor.sh")
        )
        desktop = (ROOT / ".github/workflows/desktop.yml").read_text()
        for job in (support.job("build"), desktop):
            self.assertIn("uses: ./.github/actions/prepare-vendor", job)
            self.assertIn("run: rustup toolchain install", job)
            self.assertNotIn("dtolnay/rust-toolchain@stable", job)

    def test_browser_timeout_fails_a_stalled_suite(self):
        probe = subprocess.run(
            ["node", "--test-timeout=100", "--version"],
            capture_output=True,
            timeout=10,
            check=False,
        )
        if probe.returncode:
            self.skipTest("this Node version has no test timeout option")
        body = function_body("browser_tests")
        timeout = re.search(r"--test-timeout=(\d+)", body)
        self.assertIsNotNone(timeout)
        self.assertGreater(int(timeout[1]), 0)
        # A stalled file must fail before the job is killed.
        browser_minutes = int(lanes()["browser"]["timeout"])
        self.assertLess(int(timeout[1]), browser_minutes * 60 * 1000)
        with tempfile.TemporaryDirectory() as directory:
            tests = Path(directory) / "tests/browser"
            tests.mkdir(parents=True)
            (tests / "stalled.test.js").write_text(
                'const { test } = require("node:test");\n'
                'test("stalled fixture", async () => {\n'
                "  await new Promise(resolve => setTimeout(resolve, 5000));\n"
                "});\n"
            )
            result = self.run_browser_tests(
                directory, "static", body=body.replace(timeout[0], "--test-timeout=100")
            )
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("timed out", result.stdout + result.stderr)

    def test_real_node_skips_and_todos_are_reported(self):
        with tempfile.TemporaryDirectory() as directory:
            tests = Path(directory) / "tests/browser"
            tests.mkdir(parents=True)
            (tests / "mixed.test.js").write_text(
                'const { test } = require("node:test");\n'
                'test("plain pass", () => {});\n'
                'test("a title that says # SKIP is not a skip", () => {});\n'
                'test("no browser", (t) => t.skip("chromium missing"));\n'
                'test("later", { todo: "write it" }, () => {});\n'
            )
            result = self.run_browser_tests(directory, "static")
        self.assertEqual(result.returncode, 0, result.stderr)
        reported = result.stdout.split("\n")[-3:]
        self.assertEqual(
            [line.strip() for line in reported if line.strip()],
            [
                "browser tests, 1 skipped: chromium missing",
                "browser tests, 1 todo: write it",
            ],
        )

    def test_cargo_cache_key_tracks_build_settings(self):
        for tool in ("rustc", "sha256sum"):
            if not shutil.which(tool):
                self.skipTest(f"cache key check needs {tool}")
        script = action_script("restore-cargo-cache")
        with tempfile.TemporaryDirectory() as tmp:
            output = Path(tmp) / "output"
            # One path whose banner changes, as a Clang bump unpacked over the
            # same directory does.
            compiler = Path(tmp) / "clang++"

            def install_clang(revision):
                support.write_executable(
                    compiler, f"#!/bin/sh\necho clang {revision}\n"
                )

            install_clang("1")

            def key(**settings):
                output.write_text("")
                subprocess.run(
                    ["sh", "-eu", "-c", script],
                    env=os.environ
                    | {
                        "GITHUB_OUTPUT": str(output),
                        "RUNNER_OS": "Linux",
                        "INPUTS": "lock",
                        "CXX": str(compiler),
                    }
                    | settings,
                    check=True,
                    capture_output=True,
                )
                return output.read_text()

            baseline = key()
            for name in (
                "CARGO_PROFILE_DEV_DEBUG",
                "CARGO_PROFILE_TEST_DEBUG",
                "CARGO_BUILD_RUSTFLAGS",
                "RUSTFLAGS",
                "RUSTDOCFLAGS",
                "CARGO_INCREMENTAL",
                "CC",
                "CFLAGS",
                "CXXFLAGS",
            ):
                with self.subTest(variable=name):
                    self.assertNotEqual(key(**{name: "changed"}), baseline)
            self.assertEqual(key(UNRELATED_SETTING="changed"), baseline)
            install_clang("2")
            self.assertNotEqual(key(), baseline)
            # A compiler that does not run fails the step rather than leaving
            # a key that silently lost what came after it.
            with self.assertRaises(subprocess.CalledProcessError):
                key(CXX=str(Path(tmp) / "missing-c++"))

    def apt_install(self, tmp):
        """The apt-install script against stubs, with apt's archive and the
        cache directory under TMP. A package file is named NAME_VERSION.deb.
        With $FETCH set, an install that works leaves those files in the
        archive, as a download does, and $VERSION is the version dpkg then
        reports for every package."""
        archives, debs = Path(tmp) / "archives", Path(tmp) / "debs"
        archives.mkdir()
        run = stubbed(
            tmp,
            action_script("apt-install"),
            {
                # Installed means named in $INSTALLED.
                "dpkg-query": 'case "$2" in *Version*) printf %s "${VERSION:-1}"; exit ;; esac\n'
                'case " $INSTALLED " in *" $3 "*) '
                "printf installed ;; *) exit 1 ;; esac",
                "dpkg-deb": 'f=$(basename "$3" .deb); printf "%s %s" "${f%%_*}" "${f#*_}"',
                "sudo": 'exec "$@"',
                "dpkg": 'printf "dpkg %s\\n" "$*" >> "$CALLS"',
                "sed": 'printf "sed %s\\n" "$*" >> "$CALLS"',
                # With $DOWN the installs before the DOWNth fail, as a stalled
                # mirror does. With $STALE set the first install fails, as a
                # stale list does, leaving the files $STALE names; the log it
                # just wrote says whether this is the first. With $BROKEN the
                # cached files do not install.
                "apt-get": 'shift 4; printf "apt %s\\n" "$*" >> "$CALLS"\n'
                '[ "$2" = --no-download ] && { [ -z "${BROKEN:-}" ]; exit; }\n'
                '[ -n "${STALE:-}" ] && [ "$1" = install ] '
                '&& [ "$(grep -c "^apt install" "$CALLS")" = 1 ] '
                '&& { for f in $STALE; do : > "$APT_ARCHIVES/$f"; done; exit 100; }\n'
                '[ -n "${DOWN:-}" ] && [ "$1" = install ] '
                '&& [ "$(grep -c "^apt install" "$CALLS")" -lt "$DOWN" ] && exit 100\n'
                '[ "$1" = install ] && for f in ${FETCH:-}; do : > "$APT_ARCHIVES/$f"; done\n'
                "exit 0",
            },
        )

        def install(**env):
            return run(**{"APT_ARCHIVES": str(archives), "DEBS": str(debs), **env})

        return install, archives, debs

    def test_apt_install_asks_only_for_what_is_missing(self):
        with tempfile.TemporaryDirectory() as tmp:
            install, _, _ = self.apt_install(tmp)
            self.assertEqual(
                install(PACKAGES="sqlite3 shellcheck", INSTALLED="sqlite3 shellcheck"),
                [],
            )
            self.assertEqual(
                install(PACKAGES="libglib2.0-dev mold sqlite3", INSTALLED="sqlite3"),
                ["apt install -y libglib2.0-dev mold"],
            )
            self.assertEqual(
                install(PACKAGES="mold", INSTALLED="", STALE="mold_0.deb"),
                [
                    "apt install -y mold",
                    "dpkg --configure -a",
                    "apt update",
                    "apt install -y mold",
                ],
            )
            # A stalled mirror gets two refreshed attempts, then the archive.
            fallback = install(PACKAGES="mold", INSTALLED="", DOWN="3")
            self.assertEqual(
                [line.split()[0:2] for line in fallback],
                [
                    ["apt", "install"],
                    ["dpkg", "--configure"],
                    ["apt", "update"],
                    ["apt", "install"],
                    ["dpkg", "--configure"],
                    ["sed", "-i"],
                    ["apt", "update"],
                    ["apt", "install"],
                ],
            )
            self.assertIn("mirror+file:/etc/apt/apt-mirrors.txt", fallback[5])
            self.assertIn("archive.ubuntu.com", fallback[5])

    def test_apt_install_reuses_and_keeps_the_downloaded_packages(self):
        with tempfile.TemporaryDirectory() as tmp:
            install, archives, debs = self.apt_install(tmp)
            output = Path(tmp) / "output"

            def kept(**env):
                output.write_text("")
                calls = install(GITHUB_OUTPUT=str(output), **env)
                return output.read_text(), calls

            # A stale first try leaves the old version it fetched beside the
            # one the refresh installed; only the installed one is kept.
            self.assertEqual(
                kept(PACKAGES="mold", INSTALLED="", STALE="a_0.deb", FETCH="a_1.deb")[
                    0
                ],
                "kept=1\n",
            )
            self.assertEqual(
                sorted(p.name for p in archives.iterdir()), ["a_0.deb", "a_1.deb"]
            )
            self.assertEqual(sorted(p.name for p in debs.iterdir()), ["a_1.deb"])
            # The next run installs the cached files and asks no mirror, with
            # the files in apt's archive as well as named.
            for stale in archives.iterdir():
                stale.unlink()
            self.assertEqual(
                kept(PACKAGES="mold", INSTALLED=""),
                ("", [f"apt install --no-download -y mold {debs}/a_1.deb"]),
            )
            self.assertEqual(sorted(p.name for p in archives.iterdir()), ["a_1.deb"])
            # Cached files that no longer install fall back to the mirror, and
            # the refill replaces them rather than joining them, so the next
            # run does not name the broken file again.
            self.assertEqual(
                kept(
                    PACKAGES="mold",
                    INSTALLED="",
                    BROKEN="1",
                    FETCH="a_2.deb",
                    VERSION="2",
                ),
                (
                    "kept=1\n",
                    [
                        f"apt install --no-download -y mold {debs}/a_1.deb",
                        "dpkg --configure -a",
                        "apt install -y mold",
                    ],
                ),
            )
            self.assertEqual(sorted(p.name for p in debs.iterdir()), ["a_2.deb"])
            # A lane with nothing to install keeps nothing, so nothing is saved.
            self.assertEqual(kept(PACKAGES="mold", INSTALLED="mold"), ("", []))
            # An install that never works keeps nothing and still fails.
            (debs / "a_2.deb").unlink()
            with self.assertRaises(subprocess.CalledProcessError):
                kept(PACKAGES="mold", INSTALLED="", DOWN="9")
            self.assertEqual(output.read_text(), "")
            # A cache that cannot be written costs the next run, not this one.
            (Path(tmp) / "file").write_text("")
            install(PACKAGES="mold", INSTALLED="", DEBS=str(Path(tmp) / "file/debs"))
        # A refill is saved under its own run's key and restored by prefix, so
        # a set the mirror replaced is not restored again; an exact hit guard
        # would keep the broken set for the rest of the week.
        action = (ROOT / ".github/actions/apt-install/action.yml").read_text()
        self.assertIn("restore-keys: ${{ steps.key.outputs.prefix }}\n", action)
        self.assertIn(
            "key: ${{ steps.key.outputs.prefix }}${{ github.run_id }}"
            "-${{ github.run_attempt }}\n",
            action,
        )
        self.assertNotIn("cache-hit", action)

    def test_chromium_installs_system_libraries_only_when_one_is_missing(self):
        with tempfile.TemporaryDirectory() as tmp:
            install = stubbed(
                tmp,
                action_script("chromium"),
                {
                    "npx": 'printf "npx %s\\n" "$*" >> "$CALLS"',
                    "node": 'printf "node\\n" >> "$CALLS"',
                    # What the loader prints, found or not.
                    "ldd": 'printf "%s\\n" "$LDD"',
                },
            )
            shell = Path(tmp) / ".cache/ms-playwright/chromium_headless_shell-1"
            shell.mkdir(parents=True)
            # A renamed executable leaves ldd nothing to complain about, so no
            # shell at all has to fail rather than pass as "nothing missing".
            with self.assertRaises(subprocess.CalledProcessError):
                install(HOME=tmp, LDD="")
            (shell / "chrome-headless-shell").write_text("")
            install_shell = "npx playwright install --only-shell chromium"
            self.assertEqual(
                install(HOME=tmp, LDD="\tlibnss3.so => /usr/lib/libnss3.so"),
                [install_shell, "node"],
            )
            self.assertEqual(
                install(HOME=tmp, LDD="\tlibnss3.so => not found"),
                [
                    install_shell,
                    "npx playwright install-deps chromium-headless-shell",
                    "node",
                ],
            )

    def test_every_browser_launch_is_headless(self):
        # The chromium action installs only the headless shell, so a headed or
        # channel launch would find no browser. Say so here, not in CI.
        launchers = [
            *(ROOT / "tests/browser").glob("*.js"),
            *(ROOT / "scripts").glob("*.cjs"),
            *(ROOT / "scripts").glob("*.sh"),
        ]
        for path in launchers:
            with self.subTest(path=path.name):
                self.assertNotRegex(
                    path.read_text(), r"\bheadless:(?!\s*true\b)|\bchannel:"
                )

    def test_avatar_reuses_the_gate_caches_without_saving_them(self):
        avatar = support.job("avatar")
        self.assertIn(
            "    if: github.event_name == 'schedule'"
            " || github.event_name == 'workflow_dispatch'\n",
            avatar,
        )
        # The schedule and the dispatch exist for this job alone.
        gates = gates_job()
        self.assertIn(NOT_AVATAR, gates)
        # The avatar job reaches the cargo cache through the composite that
        # restores it last, after the compiler and toolchain its key hashes.
        wrapper = (ROOT / ".github/actions/rust-build-env/action.yml").read_text()
        order = [
            wrapper.index(f"uses: ./.github/actions/{name}")
            for name in ("apt-install", "webrtc-clang", "restore-cargo-cache")
        ]
        self.assertEqual(order, sorted(order))
        self.assertLess(order[1], wrapper.index("rustup toolchain install"))
        self.assertLess(wrapper.index("rustup toolchain install"), order[2])
        self.assertNotIn("actions/cache/save", wrapper)
        self.assertNotIn("uses: actions/cache@", wrapper)
        self.assertIn(
            "        uses: ./.github/actions/rust-build-env",
            support.step(avatar, "Set up the Rust build").splitlines(),
        )
        for name, action in (
            ("Restore vendored bytes", "restore-vendor"),
            ("Install Chromium", "chromium"),
        ):
            with self.subTest(step=name):
                uses = f"        uses: ./.github/actions/{action}"
                self.assertIn(uses, support.step(avatar, name).splitlines())
                self.assertIn(uses, support.step(gates, name).splitlines())
        self.assertNotIn("actions/cache/save", avatar)
        self.assertNotIn("uses: actions/cache@", avatar)

    def test_only_the_rust_lane_fetches_clang(self):
        if os.uname().sysname != "Linux" or os.uname().machine != "x86_64":
            self.skipTest("the pinned Clang is only fetched on Linux x86_64")
        fetch = 'sh "$ROOT/scripts/fetch-clang.sh" "$ROOT/target/clang"'
        self.assertEqual(SCRIPT.read_text().count(fetch), 1)
        for lane, fetched in (("all", True), ("rust", True), ("portable", False)):
            with self.subTest(lane=lane):
                result, _ = self.run_lane(
                    lane,
                    unset_cxx=True,
                    replace=[(fetch, "{ echo fetch:clang >&2; }")],
                )
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual("fetch:clang" in result.stderr, fetched)

    def test_gate_python_floor_is_the_version_that_ships_tomllib(self):
        with tempfile.TemporaryDirectory() as directory:
            for minor in (9, 10, 11, 12):
                with self.subTest(minor=minor):
                    python = Path(directory) / f"python3.{minor}"
                    support.write_executable(
                        python,
                        "#!/bin/sh\n"
                        f"exec {shlex.quote(sys.executable)} -c "
                        + shlex.quote(
                            f"import sys; sys.version_info = (3, {minor}); "
                            "exec(sys.argv[1])"
                        )
                        + ' "$2"\n',
                    )
                    result = subprocess.run(
                        [
                            "sh",
                            "-c",
                            f"python_ok() {{\n{function_body('python_ok')}\n}}\n"
                            'python_ok "$1"',
                            "probe",
                            str(python),
                        ],
                        capture_output=True,
                        text=True,
                        check=False,
                    )
                    self.assertEqual(result.returncode, 0 if minor >= 11 else 1)

    def test_an_explicit_unsupported_python_stops_before_running_gates(self):
        with tempfile.TemporaryDirectory() as directory:
            python = Path(directory) / "old python"
            support.write_executable(python, "#!/bin/sh\nexit 1\n")
            for lane in ("portable", "rust"):
                with self.subTest(lane=lane):
                    result, gates = self.run_lane(lane, env={"PYTHON": str(python)})
                    self.assertEqual(result.returncode, 2, result.stderr)
                    self.assertEqual(gates, [])
                    self.assertIn("Python 3.11+", result.stderr)

    def test_browser_without_python_gates_runs_on_an_older_python(self):
        with tempfile.TemporaryDirectory() as directory:
            python = Path(directory) / "old python"
            support.write_executable(python, "#!/bin/sh\nexit 1\n")
            result, gates = self.run_lane("browser", env={"PYTHON": str(python)})
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertTrue(gates)
            self.assertNotIn("rust-style", gates)
            self.assertNotIn("workspace-lints", gates)

    def test_only_the_portable_lane_sets_up_the_packaging_python(self):
        # As if the Python found had no `cryptography`, so the gate would set
        # up the instructor tool's environment for the packaging tests.
        replace = [
            ("\"$1\" -c 'import cryptography'", "false"),
            (
                '"$PYTHON" "$ROOT/scripts/problem_bank/runtime.py"',
                "{ echo setup:task-tools >&2; }",
            ),
        ]
        for lane, setup in (
            ("all", True),
            ("portable", True),
            ("rust", False),
            ("browser", False),
        ):
            with self.subTest(lane=lane):
                # An empty name keeps the lookup this test is about.
                env = {"CODETRIAL_TASK_TOOLS": ""}
                result, _ = self.run_lane(lane, replace=replace, env=env)
                self.assertEqual("setup:task-tools" in result.stderr, setup)
        self.assertEqual(
            condition(gates_job(), "Place the instructor packaging environment"),
            "matrix.lane == 'portable'",
        )

    def test_a_named_packaging_environment_is_set_up_beside_a_ready_python(self):
        # A runner's system Python can already import `cryptography`; CI names
        # its own environment so the packaging tests run in a venv regardless.
        setup = (
            '"$PYTHON" "$ROOT/scripts/problem_bank/runtime.py"',
            "{ echo setup:task-tools >&2; }",
        )
        ready = ("\"$1\" -c 'import cryptography'", "true")
        for named, expected in (("/nonexistent/task-tools", True), ("", False)):
            with self.subTest(named=named):
                env = {"CODETRIAL_TASK_TOOLS": named}
                result, _ = self.run_lane("portable", replace=[ready, setup], env=env)
                self.assertEqual("setup:task-tools" in result.stderr, expected)

    def test_portable_windows_python_after_setup(self):
        # None means setup succeeded without creating an interpreter.
        for crypto in (None, 0, 1):
            with (
                self.subTest(crypto=crypto),
                tempfile.TemporaryDirectory() as directory,
            ):
                tools = Path(directory) / "task tools"
                setup = "true"
                if crypto is not None:
                    stub = Path(directory) / "python.exe"
                    write_probe_python(stub, version=0, crypto=crypto)
                    setup = (
                        '{ mkdir -p "$CODETRIAL_TASK_TOOLS/Scripts" && '
                        f"cp {shlex.quote(stub.as_posix())} "
                        '"$CODETRIAL_TASK_TOOLS/Scripts/"; }'
                    )
                result, gates = self.run_lane(
                    "portable",
                    env={"PYTHON": "", "CODETRIAL_TASK_TOOLS": tools.as_posix()},
                    replace=[
                        (
                            "set -u\n",
                            "set -u\nuname() { echo MINGW64_NT; }\n" + BOOTSTRAP_PYTHON,
                        ),
                        ('"$PYTHON" "$ROOT/scripts/problem_bank/runtime.py"', setup),
                        TRACE_SELECTED_PYTHON,
                    ],
                )
                windows = tools / "Scripts/python.exe"
                if crypto is not None:
                    log_path = tools / "Scripts/python.exe.log"
                    self.assertTrue(log_path.is_file())
                    log = log_path.read_text().splitlines()
                    self.assertTrue(
                        any("sys.version_info" in line for line in log), log
                    )
                    self.assertIn("-c import cryptography", log)
                if crypto != 0:
                    self.assertEqual(result.returncode, 1, result.stderr)
                    self.assertIn("failed gates: task-tools", result.stderr)
                    self.assertIn("selected:python3", result.stdout.splitlines())
                    self.assertIn(
                        "skipping instructor packaging tests: python3 has no `cryptography`",
                        result.stderr,
                    )
                    self.assertNotIn("task-package-tests", gates)
                    self.assertNotIn("task-authoring-tests", gates)
                    self.assertIn("task-mode-tests", gates)
                else:
                    self.assertEqual(result.returncode, 0, result.stderr)
                    self.assertIn("task-package-tests", gates)
                    self.assertIn("task-authoring-tests", gates)
                    self.assertIn(
                        f"selected:{windows.as_posix()}", result.stdout.splitlines()
                    )

    def test_rust_explicit_python_takes_precedence_over_windows_task_tools(self):
        for version, status in ((0, 0), (1, 2)):
            with (
                self.subTest(version=version),
                tempfile.TemporaryDirectory() as directory,
            ):
                tools = Path(directory) / "task tools"
                (tools / "Scripts").mkdir(parents=True)
                write_probe_python(tools / "Scripts/python.exe", version=0, crypto=0)
                explicit = Path(directory) / "explicit python"
                write_probe_python(explicit, version=version, crypto=0)
                result, gates = self.run_lane(
                    "rust",
                    env={
                        "PYTHON": explicit.as_posix(),
                        "CODETRIAL_TASK_TOOLS": tools.as_posix(),
                    },
                    replace=[
                        ("set -u\n", "set -u\nuname() { echo Windows_NT; }\n"),
                        TRACE_SELECTED_PYTHON,
                    ],
                )
                self.assertEqual(result.returncode, status, result.stderr)
                self.assertIn(
                    f"selected:{explicit.as_posix()}", result.stdout.splitlines()
                )
                self.assertFalse((tools / "Scripts/python.exe.log").exists())
                self.assertIn(
                    "sys.version_info", explicit.with_suffix(".log").read_text()
                )
                if status:
                    self.assertEqual(gates, [])
                    self.assertIn("Python 3.11+", result.stderr)
                else:
                    self.assertIn("workspace-lints", gates)

    def test_rust_task_tools_layout_selection(self):
        usable = (0, 0)
        bad_version = (1, 0)
        bad_import = (0, 1)
        for platform, posix, windows, system_status, expected in (
            ("Linux", usable, usable, 0, "bin/python"),
            ("Linux", None, usable, 0, "python3"),
            ("Linux", bad_import, usable, 0, "python3"),
            ("Linux", bad_version, usable, 0, "python3"),
            ("Windows_NT", None, usable, 0, "Scripts/python.exe"),
            ("Windows_NT", None, usable, 1, "Scripts/python.exe"),
            ("Windows_NT", usable, None, 0, "bin/python"),
            ("Windows_NT", usable, usable, 0, "Scripts/python.exe"),
            ("MSYS_NT-10.0", usable, usable, 0, "Scripts/python.exe"),
            ("CYGWIN_NT-10.0", usable, usable, 0, "Scripts/python.exe"),
            ("Windows_NT", usable, bad_version, 0, "bin/python"),
            ("Windows_NT", usable, bad_import, 0, "bin/python"),
            ("Windows_NT", bad_import, bad_version, 0, "python3"),
            ("Windows_NT", bad_version, bad_import, 0, "python3"),
        ):
            with (
                self.subTest(
                    platform=platform,
                    posix=posix,
                    windows=windows,
                    system_status=system_status,
                ),
                tempfile.TemporaryDirectory() as directory,
            ):
                tools = Path(directory) / "task tools"
                if posix is not None:
                    (tools / "bin").mkdir(parents=True)
                    write_probe_python(tools / "bin/python", *posix)
                if windows is not None:
                    (tools / "Scripts").mkdir(parents=True)
                    write_probe_python(tools / "Scripts/python.exe", *windows)
                result, gates = self.run_lane(
                    "rust",
                    env={"PYTHON": "", "CODETRIAL_TASK_TOOLS": tools.as_posix()},
                    replace=[
                        (
                            "set -u\n",
                            f"set -u\nuname() {{ echo {platform}; }}\npython3() {{ return {system_status}; }}\n",
                        ),
                        TRACE_SELECTED_PYTHON,
                    ],
                )
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertIn("workspace-lints", gates)
                if platform == "Linux":
                    self.assertFalse((tools / "Scripts/python.exe.log").exists())
                selected = (
                    (tools / expected).as_posix() if "/" in expected else expected
                )
                self.assertIn(f"selected:{selected}", result.stdout.splitlines())

    def test_each_lane_installs_what_its_gates_need(self):
        gates, matrix = gates_job(), lanes()
        self.assertEqual(condition(gates, "Install system packages"), "matrix.packages")
        self.assertEqual(condition(gates, "Install Rust"), "matrix.lane != 'browser'")
        self.assertTrue(
            {
                "mold",
                "sqlite3",
                "libglib2.0-dev",
                "libwebkit2gtk-4.1-dev",
                "libxdo-dev",
                "libssl-dev",
                "librsvg2-dev",
            }
            <= set(matrix["rust"]["packages"].split())
        )
        self.assertEqual(
            set(matrix["portable"]["packages"].split()), {"shellcheck", "shfmt"}
        )
        # The browser lane builds nothing, so it installs only what its tests
        # run as programs: the long-interview schedule decodes its clips with
        # ffmpeg, and a skipped check fails the run.
        self.assertEqual(
            set(matrix["browser"]), {"lane", "shard", "timeout", "packages"}
        )
        self.assertEqual(set(matrix["browser"]["packages"].split()), {"ffmpeg"})
        for name in ("ruff", "commentflow", "actionlint"):
            with self.subTest(tool=name):
                self.assertEqual(
                    condition(gates, f"Install {name}"), "matrix.lane == 'portable'"
                )
        self.assertEqual(
            condition(gates, "Install cargo-deny"), "matrix.lane == 'rust'"
        )
        self.assertEqual(
            condition(gates, "Install Chromium"), "matrix.lane != 'portable'"
        )
        # After the gates pass, so the binary is this checkout's.
        for name in (
            "Prove the build names its commit",
            "Run the browser interview check",
        ):
            self.assertEqual(condition(gates, name), "matrix.lane == 'rust'")
        # Every lane restores the vendor tree and Chromium; one lane saves each,
        # after its gates, under the key the restores asked for.
        self.assertEqual(condition(gates, "Restore vendored bytes"), "")
        for name, lane, step_id in (
            ("Save vendored bytes", "portable", "vendor"),
            ("Save Chromium", "browser", "chromium"),
        ):
            with self.subTest(step=name):
                self.assertEqual(
                    condition(gates, name),
                    f"github.event_name != 'merge_group' && matrix.lane == '{lane}' && "
                    f"steps.{step_id}.outputs.cache-hit != 'true'",
                )
                self.assertIn(
                    f"key: ${{{{ steps.{step_id}.outputs.key }}}}",
                    support.step(gates, name),
                )
                self.assertLess(
                    gates.index("- name: Run gates"), gates.index(f"- name: {name}")
                )
        # GitHub reads 0 as false, so `portable && 0 || 1` would always be 1.
        self.assertIn(
            "fetch-depth: ${{ matrix.lane != 'portable' && 1 || 0 }}\n", gates
        )

    def test_formatter_skips_join_the_summary(self):
        with tempfile.TemporaryDirectory() as directory:
            work = Path(directory) / "repo"
            (work / "scripts").mkdir(parents=True)
            shutil.copy(ROOT / "scripts/indent.sh", work / "scripts/indent.sh")
            (work / "example.sh").write_text("#!/bin/sh\necho ok\n")
            (work / "Cargo.toml").write_text("")
            (work / ".editorconfig").write_text("")
            subprocess.run(["git", "init", "-q"], cwd=work, check=True)
            # Only the plumbing indent.sh needs, so no formatter is on PATH.
            tools = Path(directory) / "bin"
            tools.mkdir()
            for tool in (
                "git",
                "sort",
                "tar",
                "mktemp",
                "cat",
                "cmp",
                "grep",
                "rm",
                "dirname",
                "tr",
            ):
                found = shutil.which(tool)
                self.assertIsNotNone(found, tool)
                (tools / tool).symlink_to(found)

            def indent(*flags):
                return subprocess.run(
                    [shutil.which("sh"), "scripts/indent.sh", *flags],
                    cwd=work,
                    env={"PATH": str(tools), "HOME": directory},
                    capture_output=True,
                    text=True,
                    timeout=60,
                    check=False,
                )

            result = indent("--check", "--skip-missing")
            # Outside the gate a missing formatter is a failure, not a pass
            # with a footnote.
            strict = indent("--check")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn(
            "formatting, commentflow not installed",
            self.reported_skips("formatting", result.stderr),
        )
        self.assertIn("not checked: commentflow shfmt.", result.stdout)
        self.assertEqual(strict.returncode, 2, strict.stderr)
        self.assertIn("commentflow: install", strict.stderr)

    def test_python_skips_join_the_summary(self):
        with tempfile.TemporaryDirectory() as directory:
            suite = Path(directory) / "test_skips.py"
            suite.write_text(
                "import unittest\n"
                "class Cases(unittest.TestCase):\n"
                "    def test_runs(self):\n"
                "        pass\n"
                "    def test_skips(self):\n"
                "        self.skipTest('tool missing')\n"
            )
            result = subprocess.run(
                [sys.executable, str(ROOT / "scripts/run-python-tests.py"), str(suite)],
                capture_output=True,
                text=True,
                timeout=60,
                check=False,
            )
        self.assertEqual(result.returncode, 0, result.stderr)
        reported = self.reported_skips('"python tests"', result.stderr)
        self.assertEqual(len(reported), 1, reported)
        self.assertRegex(reported[0], r"^python tests, test_skips .*: tool missing$")

    def test_unknown_lane_fails_before_running_any_gate(self):
        result, gates = self.run_lane("typo")
        self.assertEqual(result.returncode, 2)
        self.assertEqual(gates, [])
        self.assertIn("usage:", result.stderr)


def function_source(name):
    """A whole shell function of scripts/test.sh, as the gate defines it."""
    return support.function_source(SCRIPT.read_text(), name)


class GateHelperTests(unittest.TestCase):
    """The exclusion notice, run as the gate defines it."""

    sh = staticmethod(support.sh)

    def repo(self, files=None):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        for name, body in (files or {}).items():
            (root / name).parent.mkdir(parents=True, exist_ok=True)
            (root / name).write_text(body)
        done = self.sh(
            f"git init -q -b main . && git add -A && {support.COMMIT} --allow-empty -m x",
            root,
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        return root

    def exclusions(self, base, head):
        def config(entries):
            body = "".join(f'    "{e}",\n' for e in entries)
            return f"# EXCLUSIONS: {len(entries)}\nx = [\n{body}]\n"

        origin = self.repo({".cargo/mutants.toml": config(base)})
        clone = Path(tempfile.mkdtemp(dir=origin.parent))
        self.addCleanup(shutil.rmtree, clone, True)
        self.assertEqual(
            self.sh(f"git clone -q {shlex.quote(str(origin))} c", clone).returncode, 0
        )
        (clone / "c/.cargo/mutants.toml").write_text(config(head))
        script = f"ROOT={shlex.quote(str(clone / 'c'))}; {function_source('mutants_exclusions')}\nmutants_exclusions"
        return self.sh(script, clone / "c")

    def test_an_added_exclusion_is_named_and_the_run_still_passes(self):
        done = self.exclusions(["a"], ["a", "b"])
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertIn("stops the mutation gate judging", done.stderr)
        self.assertIn('"b"', done.stderr)
        self.assertNotIn('"a"', done.stderr)

    def test_a_removed_or_unchanged_list_prints_nothing(self):
        for base, head in ((["a", "b"], ["a"]), (["a"], ["a"])):
            done = self.exclusions(base, head)
            self.assertEqual((done.returncode, done.stderr), (0, ""), (base, head))

    def test_a_count_that_disagrees_with_the_list_still_fails(self):
        root = self.repo(
            {".cargo/mutants.toml": '# EXCLUSIONS: 2\nx = [\n    "a",\n]\n'}
        )
        script = f"ROOT={shlex.quote(str(root))}; {function_source('mutants_exclusions')}\nmutants_exclusions"
        self.assertEqual(self.sh(script, root).returncode, 1)


class VerifyVendorTests(unittest.TestCase):
    """scripts/verify-vendor.sh on a vendor tree of its own."""

    def verify(self, pinned, unpinned=(), links=()):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            vendor = root / "web/vendor/pack"
            vendor.mkdir(parents=True)
            (root / "scripts").mkdir()
            shutil.copy(ROOT / "scripts/verify-vendor.sh", root / "scripts")
            for name in (*pinned, *unpinned):
                (vendor / name).write_text(name)
            for name in links:
                (vendor / name).symlink_to(pinned[0])
            sums = "".join(
                f"{hashlib.sha256(name.encode()).hexdigest()}  {name}\n"
                for name in pinned
            )
            (vendor / "SHA256SUMS").write_text(sums)
            return support.sh("sh scripts/verify-vendor.sh", root)

    def test_a_tree_pinned_in_full_passes(self):
        done = self.verify(["a.js", "a.js.map"])
        self.assertEqual(done.returncode, 0, done.stderr)

    def test_a_pin_covers_only_the_file_it_names(self):
        done = self.verify(["a.js.map"], unpinned=["a.js"])
        self.assertEqual(done.returncode, 1)
        self.assertIn("unpinned vendored file: web/vendor/pack/a.js\n", done.stderr)

    def test_an_unpinned_link_is_refused(self):
        done = self.verify(["a.js"], links=["b.js"])
        self.assertEqual(done.returncode, 1)
        self.assertIn("unpinned vendored file: web/vendor/pack/b.js\n", done.stderr)


class BuildHooksTests(unittest.TestCase):
    # The check is skipped where CI sets the switch, which is also where this
    # suite runs, so each case clears it and builds with git configs of its own.
    # RUSTFLAGS too: the workflow's mold flag names a linker this lane does not
    # install, and an empty crate has no use for it.
    def env(self, base):
        env = dict(os.environ)
        env.pop("CODETRIAL_SKIP_HOOKS", None)
        return env | {
            "RUSTFLAGS": "",
            "GIT_CONFIG_GLOBAL": str(base / "gitconfig"),
            "GIT_CONFIG_NOSYSTEM": "1",
            "CARGO_TARGET_DIR": str(base / "target"),
        }

    def test_every_cargo_build_repairs_or_refuses_the_hooks(self):
        if not shutil.which("cargo"):
            self.skipTest("build hook check needs cargo")
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp).resolve()
            repo = base / "repo"
            env = self.env(base)
            shutil.copytree(ROOT / "scripts/hook-check", repo / "scripts/hook-check")
            for source in (ROOT / "scripts").glob("git-*.sh"):
                shutil.copy(source, repo / "scripts")
            shutil.copy(ROOT / "scripts/install-git-hooks.sh", repo / "scripts")
            (repo / "Cargo.toml").write_text(
                '[workspace]\nmembers = ["scripts/hook-check"]\nresolver = "3"\n'
                "[workspace.lints]\n"
            )
            subprocess.run(["git", "init", "-q"], cwd=repo, env=env, check=True)

            def build(check=True, skip=None):
                extra = {} if skip is None else {"CODETRIAL_SKIP_HOOKS": skip}
                result = subprocess.run(
                    ["cargo", "build", "--offline"],
                    cwd=repo,
                    env=env | extra,
                    capture_output=True,
                    text=True,
                )
                if check:
                    self.assertEqual(result.returncode, 0, result.stderr)
                return result

            build()
            hook = repo / ".git/hooks/commit-msg"

            # Neither change moves an mtime Cargo watches; the next build
            # still puts each right.
            hook.chmod(0o644)
            gone = repo / ".git/hooks/pre-commit"
            gone.unlink()
            build()
            self.assertTrue(os.access(hook, os.X_OK))
            self.assertTrue(os.access(gone, os.X_OK))

            (base / "gitconfig").write_text(f"[core]\n\thooksPath = {base}/shared\n")
            refused = build(check=False)
            self.assertNotEqual(refused.returncode, 0)
            self.assertIn("SHARED", refused.stderr)
            self.assertIn("CODETRIAL_SKIP_HOOKS=1", refused.stderr)
            build(skip="1")
            # Set but empty is how an unset export in a script reads; it skips
            # nothing.
            self.assertNotEqual(build(check=False, skip="").returncode, 0)

    def test_build_installs_only_in_its_own_checkout(self):
        if not shutil.which("rustc"):
            self.skipTest("build hook check needs rustc")
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp).resolve()
            binary = base / "build-script"
            subprocess.run(
                [
                    "rustc",
                    "--edition=2024",
                    str(ROOT / "scripts/hook-check/build.rs"),
                    "-o",
                    str(binary),
                ],
                check=True,
                capture_output=True,
            )
            env = self.env(base)
            repo = base / "repo"
            repo.mkdir()
            subprocess.run(["git", "init", "-q", str(repo)], env=env, check=True)

            def installs(root):
                crate = root / "scripts/hook-check"
                crate.mkdir(parents=True)
                (root / "scripts/install-git-hooks.sh").write_text(
                    '#!/bin/sh\nprintf installed > "$PWD/installed"\n'
                )
                subprocess.run(
                    [str(binary)],
                    cwd=crate,
                    env=env | {"CARGO_MANIFEST_DIR": str(crate)},
                    check=True,
                    capture_output=True,
                )
                return (root / "installed").exists()

            self.assertTrue(installs(repo))
            # git skips a `.git` it cannot read and finds the outer repository,
            # whose hooks are not this crate's to install.
            stray = repo / "stray"
            (stray / ".git").mkdir(parents=True)
            self.assertFalse(installs(stray))
            broken = repo / "broken"
            broken.mkdir()
            (broken / ".git").write_text("gitdir: missing\n")
            self.assertFalse(installs(broken))


if __name__ == "__main__":
    unittest.main()
