"""The shape of the mutation job and the aggregate status in check.yml."""

from itertools import product
import os
from pathlib import Path
import re
import shutil
import shlex
import subprocess
import tempfile
import unittest

import support

ROOT = Path(__file__).resolve().parents[1]


class MutantsJobTests(unittest.TestCase):
    def setUp(self):
        self.body = support.job("mutants")

    def test_waits_for_the_gates_and_the_plan(self):
        needs = support.needs_of(self.body)
        self.assertLessEqual({"gates", "plan-mutants"}, needs)

    def test_starts_only_after_both_succeed_with_work_to_do(self):
        condition = support.header(self.body, "if").strip("${} ")
        # Exactly these terms, all required. `!cancelled()` replaces the
        # implicit success() that would otherwise skip the job. plan-mutants
        # is skipped on push and merge_group, where its count output is empty
        # and would pass the != '0' guard on its own.
        self.assertEqual(
            [
                "!cancelled()",
                "needs.plan-mutants.result == 'success'",
                "needs.gates.result == 'success'",
                "needs.plan-mutants.outputs.count != '0'",
            ],
            [term.strip() for term in condition.split("&&")],
        )


def mutants_invocations(body):
    """The argument words of every `cargo mutants` command.

    Continuation lines are joined, comments dropped, and the words end at the
    first redirection, pipe or `||`, so a flag only counts when the shell would
    pass it.
    """
    found = []
    for command in re.findall(
        r"^[^#\n]*?cargo mutants\b((?:[^\n]*\\\n)*[^\n]*)", body, re.M
    ):
        words = []
        for word in shlex.split(command.replace("\\\n", " "), comments=True):
            if word[0] in "|>":
                break
            words.append(word)
        found.append(words)
    return found


class MutantsLockfileTests(unittest.TestCase):
    def setUp(self):
        self.plan = mutants_invocations(support.job("plan-mutants"))
        self.shard = mutants_invocations(support.job("mutants"))

    def test_every_selecting_or_running_command_holds_the_lockfile(self):
        # cargo-mutants forwards the flag to every cargo it runs; without it
        # a mutant can be judged against a lockfile cargo quietly updated.
        commands = self.plan + self.shard
        self.assertEqual(3, len(commands))
        for words in commands:
            self.assertIn("--cargo-arg=--locked", words, words)

    def test_plan_and_shard_select_the_same_mutants(self):
        # The shard count comes from the plan's list, so what is listed has to
        # match on both sides: the same flags with the same values.
        def selection(words):
            kept, skip = [], False
            for word in words:
                if skip:
                    skip = False
                elif word == "--shard":
                    skip = True
                elif word not in ("--list", "--in-place"):
                    kept.append(word)
            return sorted(kept)

        listings = [w for w in self.plan + self.shard if "--list" in w]
        self.assertEqual(2, len(listings))
        self.assertEqual(selection(listings[0]), selection(listings[1]))
        run = next(w for w in self.shard if "--list" not in w)
        self.assertEqual(selection(listings[1]), selection(run))


class MutantsLocalRunDocsTests(unittest.TestCase):
    """docs/development.md tells a contributor to run what CI's shard step runs."""

    def setUp(self):
        self.text = (support.ROOT / "docs/development.md").read_text()
        self.block = support.section(
            self.text, "```sh\nSCRATCH=", "```\n", "the local mutation commands"
        )

    def test_both_documented_commands_hold_the_lockfile_like_ci(self):
        documented = mutants_invocations(self.block)
        self.assertEqual(2, len(documented))
        for words in documented:
            self.assertIn("--cargo-arg=--locked", words, words)

    def test_the_run_selects_what_the_shard_step_selects(self):
        # Only the diff's location and the shard differ between a local run and
        # a shard of CI's plan.
        def selection(words):
            kept, skip = [], False
            for word in words:
                if skip:
                    skip = False
                elif word in ("--in-diff", "--shard"):
                    skip = True
                elif word != "--list":
                    kept.append(word)
            return sorted(kept)

        run = next(w for w in mutants_invocations(self.block) if "--list" not in w)
        shard = next(
            w for w in mutants_invocations(support.job("mutants")) if "--list" not in w
        )
        self.assertEqual(selection(shard), selection(run))


class AggregateStatusTests(unittest.TestCase):
    def test_release_does_not_wait_for_mutants(self):
        needs = support.needs_of(support.job("release"))
        self.assertNotIn("mutants", needs)
        self.assertNotIn("plan-mutants", needs)


def steps_text(body):
    """What follows `steps:`, so the job's own keys are not read as a step's."""
    return support.section(body, "\n    steps:\n", "\0", "steps")


def run_blocks(body):
    """Every `run: |` script of a job, dedented as the shell reads it."""
    blocks = []
    key = re.compile(r"^ *run: \|\n", re.M)
    rest = body
    while (found := key.search(rest)) is not None:
        blocks.append(support.run_block(rest))
        rest = rest[found.end() :]
    return blocks


# What the base branch must hold for preflight to judge anything.
GATE_FILES = {
    "gatherer": ".claude/skills/codetrial-triage/gate-evidence.sh",
    "checker": "scripts/check-gate-evidence.py",
    "fetcher": "scripts/fetch-gate-note.sh",
}


class PreflightJobTests(unittest.TestCase):
    def setUp(self):
        self.body = support.job("preflight")

    def test_runs_only_for_a_pull_request(self):
        self.assertEqual(
            "github.event_name == 'pull_request'", support.header(self.body, "if")
        )

    def test_is_bounded_and_read_only(self):
        self.assertEqual("ubuntu-24.04", support.header(self.body, "runs-on"))
        self.assertEqual("5", support.header(self.body, "timeout-minutes"))
        perms = support.section(
            self.body, "    permissions:\n", "\n    steps:", "permissions"
        )
        # pull-requests: the pull request and its file list come from the pulls
        # API, which a private repository serves only to this scope.
        self.assertEqual(
            {"contents": "read", "pull-requests": "read"},
            dict(re.findall(r"^      ([a-z-]+): (\S+)$", perms, re.M)),
        )

    def test_checks_out_the_base_and_never_the_head(self):
        steps = steps_text(self.body)
        self.assertEqual(1, steps.count("actions/checkout@"))
        checkout = support.section(steps, "actions/checkout@", "\n      - ", "checkout")
        self.assertIn("ref: ${{ github.event.pull_request.base.sha }}", checkout)
        self.assertIn("persist-credentials: false", checkout)
        self.assertIn("path: base", checkout)
        self.assertNotIn("head", checkout)
        # No other action runs, and every script a run line starts is the base's.
        self.assertEqual(
            ["actions/checkout"],
            [u.split("@")[0] for u in re.findall(r"uses: (\S+)", self.body)],
        )
        for block in run_blocks(self.body):
            for script in re.findall(
                r"\b(?:sh|python3\.12|bash) +(\S+\.(?:sh|py))\b", block
            ):
                self.assertTrue(script.startswith("base/"), script)

    def test_event_data_reaches_the_script_only_through_env(self):
        for block in run_blocks(self.body):
            self.assertNotIn("${{", block)
        # Every expression is an `env:` value or the checkout's `ref:`.
        for line in steps_text(self.body).splitlines():
            if "${{" in line:
                self.assertRegex(
                    line, r"^ {10}(?:[A-Z_]+|ref): \$\{\{ [^}]+\}\}$", line
                )

    def test_pull_request_text_cannot_leave_the_job(self):
        self.assertNotIn("\n    outputs:", self.body)
        for name in ("GITHUB_ENV", "GITHUB_OUTPUT", "GITHUB_PATH", "GITHUB_STATE"):
            self.assertNotIn(name, self.body)
        env = support.section(self.body, "        env:\n", "        run:", "env")
        # What it hands the script is a number, a sha and the repository name:
        # not the title, body, branch name or login, which a pull request writes.
        for field in ("title", "body", "head.ref", "label", "user.login"):
            self.assertNotIn(f"pull_request.{field}", env)
        self.assertIn("github.event.pull_request.head.sha", env)

    def test_judges_with_the_base_scripts_and_names_the_interpreter(self):
        block = run_blocks(self.body)[0]
        for path in GATE_FILES.values():
            self.assertIn(f"base/{path}", block)
        self.assertIn("GATE_EVIDENCE_PYTHON: python3.12", self.body)

    def run_step(self, present, status=0, reason="the reason", out=None, err=""):
        """Run the step's script over a base checkout holding `present` files.

        The stub gatherer prints `out` (a verdict naming `reason` when None) on
        stdout and `err` on stderr, then exits `status`.
        """
        block = run_blocks(self.body)[0]
        with tempfile.TemporaryDirectory() as work:
            for key in present:
                path = Path(work, "base", GATE_FILES[key])
                path.parent.mkdir(parents=True, exist_ok=True)
                said = '{"reason": "%s"}' % reason if out is None else out
                body = (
                    f"#!/bin/sh\ncat <<'__OUT__'\n{said}\n__OUT__\n"
                    f"cat >&2 <<'__ERR__'\n{err}\n__ERR__\nexit {status}\n"
                )
                path.write_text(body if key == "gatherer" else "")
            return subprocess.run(
                # dash where there is one: its `echo` expands escapes, so the
                # step must not rely on a shell that does not.
                [shutil.which("dash") or "sh", "-c", block],
                cwd=work,
                env=dict(
                    os.environ, REPOSITORY="o/r", PULL_NUMBER="1", HEAD_SHA="a" * 40
                ),
                capture_output=True,
                text=True,
            )

    def test_a_base_without_the_check_passes_with_one_line(self):
        done = self.run_step([])
        self.assertEqual(0, done.returncode)
        self.assertEqual(1, len(done.stdout.splitlines()))

    def test_a_base_with_part_of_the_check_fails_closed(self):
        for present in (["gatherer"], ["checker", "fetcher"], ["gatherer", "checker"]):
            self.assertEqual(1, self.run_step(present).returncode, present)

    def test_each_verdict_maps_to_an_exit_and_a_message(self):
        everything = ["gatherer", "checker", "fetcher"]
        self.assertEqual(0, self.run_step(everything, 0).returncode)
        asked = self.run_step(everything, 1)
        self.assertEqual(1, asked.returncode)
        self.assertIn("./scripts/test.sh", asked.stdout)
        self.assertIn("the reason", asked.stdout)
        # An unjudgeable head and a gatherer that died without a verdict fail.
        for status in (2, 127):
            closed = self.run_step(everything, status, reason="")
            self.assertEqual(1, closed.returncode, status)
            self.assertIn("fails closed", closed.stdout)

    def test_no_gatherer_output_can_forge_a_workflow_command(self):
        # The gatherer reads data a pull request writes, so whatever it prints,
        # on either stream and on any exit, must not put a `::` command in the
        # log: the one `::error::` line is the step's own.
        everything = ["gatherer", "checker", "fetcher"]
        newline = r'{"reason": "no receipt\n::add-mask::topsecret\n::error::forged"}'
        garbage = "::add-mask::topsecret\nx\n::error::forged\r::stop-commands::k"
        control = r'{"reason": "tab\u0007bell\r::error::x"}'
        long = '{"reason": "%s"}' % ("a" * 1000)
        for status in (0, 1, 2, 127):
            for out, err in (
                (newline, ""),
                (garbage, garbage),
                (control, garbage),
                # A literal backslash-n, which an `echo` that expands escapes
                # (dash's) would turn into a line break.
                (r'{"reason": "x\\n::stop-commands::k\\r"}', ""),
                # No usable verdict, so the first stderr line is the reason.
                ("not json", "x\r::add-mask::topsecret\n::error::forged"),
                (long, ""),
            ):
                with self.subTest(status=status, out=out[:20]):
                    done = self.run_step(everything, status, out=out, err=err)
                    log = (done.stdout + done.stderr).replace("\r", "\n")
                    commands = [x for x in log.splitlines() if x.startswith("::")]
                    self.assertEqual(0 if status == 0 else 1, len(commands), commands)
                    for line in commands:
                        self.assertTrue(line.startswith("::error::gate evidence"), line)
                        self.assertLessEqual(len(line), 400)
                    self.assertTrue(log.replace("\n", "").isprintable(), log)

    def test_repeats_the_checkers_install_steps(self):
        # The shared gatherer keeps one line of the checker's message, so the
        # step says the steps itself; they must stay the checker's words.
        source = (ROOT / "scripts/check-gate-evidence.py").read_text()
        guidance = re.search(r'GUIDANCE = \(\n    "([^"]+)"', source)
        self.assertIn(guidance[1], self.body)

    def test_only_the_description_workflow_uses_a_target_trigger(self):
        found = sorted(
            path.name
            for path in (ROOT / ".github/workflows").glob("*.yml")
            if re.search(
                r"^\s*(pull_request_target|workflow_run):", path.read_text(), re.M
            )
        )
        self.assertEqual(["pr-description.yml"], found)


class PreflightWiringTests(unittest.TestCase):
    def test_gates_wait_for_it_and_keep_the_skipped_arm(self):
        body = support.job("gates")
        self.assertIn("preflight", support.needs_of(body))
        self.assertEqual(
            [
                "!cancelled()",
                "(needs.preflight.result == 'success' || needs.preflight.result == 'skipped')",
                "github.event_name != 'schedule'",
                "github.event_name != 'workflow_dispatch'",
            ],
            [t.strip() for t in support.header(body, "if").strip("${} ").split("&&")],
        )

    def test_the_plan_waits_for_it_without_cancelled(self):
        plan = support.job("plan-mutants")
        self.assertIn("preflight", support.needs_of(plan))
        self.assertNotIn("cancelled()", support.header(plan, "if"))
        self.assertNotIn("always()", support.header(plan, "if"))

    def test_the_aggregate_lists_it(self):
        body = support.job("check")
        self.assertIn("preflight", support.needs_of(body))
        self.assertIn("| preflight |", body)
        self.assertIn("PREFLIGHT: ${{ needs.preflight.result }}", body)

    def test_release_and_build_do_not_wait_for_it(self):
        self.assertNotIn("preflight", support.needs_of(support.job("release")))
        self.assertNotIn("\n    needs:", support.job("build"))

    def test_release_survives_the_skipped_preflight_behind_the_gates(self):
        # A push skips preflight, and an implicit success() fails a job whose
        # ancestor was skipped even when its direct needs passed. Release sat
        # skipped on every push to main that way, leaving `latest` stale.
        condition = support.header(support.job("release"), "if")
        results = dict.fromkeys(
            (
                "gates",
                "audit",
                "build",
                "windows-clippy",
                "plan-macos",
                "macos-scripts",
            ),
            "success",
        )
        outputs = {"plan-macos.needed": "true"}
        self.assertTrue(evaluate(condition, "push", results, outputs=outputs))
        for name in results:
            for bad in ("failure", "skipped", "cancelled"):
                self.assertFalse(
                    evaluate(condition, "push", {**results, name: bad}, outputs=outputs)
                )
        self.assertFalse(evaluate(condition, "push", results, cancelled=True))
        for event in ("pull_request", "merge_group", "schedule", "workflow_dispatch"):
            self.assertFalse(evaluate(condition, event, results), event)
        # The reason the status function is needed: preflight is an ancestor.
        self.assertIn("preflight", ancestors(support.job("release")))


def evaluate(condition, event, results, cancelled=False, outputs=None, pull=None):
    """A job condition over an event and the results of the jobs it needs.

    Enough of GitHub's expression language for what this workflow writes. It
    shows the text means what the comments say for the cases they name; it does
    not show that GitHub reads a skipped dependency, an empty output or
    `fromJson` the same way.
    """
    text = condition.strip().removeprefix("${{").removesuffix("}}").strip()
    text = re.sub(r"needs\.([a-z-]+)\.result", lambda m: f"R[{m[1]!r}]", text)
    text = re.sub(
        r"needs\.([a-z-]+)\.outputs\.(\w+)", lambda m: f"O[{m[1] + '.' + m[2]!r}]", text
    )
    text = text.replace("github.event_name", "E")
    text = re.sub(
        r"github\.event\.pull_request\.([a-z_.]+)",
        lambda m: f"P.get({m[1]!r}, 'same')",
        text,
    )
    text = text.replace("github.repository", "'same'")
    text = text.replace("github.ref", "'refs/heads/main'")
    text = text.replace("!cancelled()", "(not C)").replace("always()", "True")
    text = re.sub(r"!(?!=)", "not ", text)
    text = text.replace("&&", " and ").replace("||", " or ")
    scope = {
        "E": event,
        "R": results,
        "O": outputs or {},
        "C": cancelled,
        "P": pull or {},
    }
    return bool(eval(text, {"__builtins__": {}}, scope))


def direct_needs(body):
    return support.needs_of(body) if "\n    needs:" in "\n" + body else set()


def ancestors(body):
    """Every job a job waits on, directly or through the jobs it waits on."""
    needs = direct_needs(body)
    return needs.union(*(ancestors(support.job(name)) for name in needs))


def simulate(event, preflight_fails=False):
    """Each gating job's result, assuming a job that starts passes."""
    results = {}
    outputs = {"plan-mutants.count": "3", "plan-macos.needed": "true"}
    for name in (
        "preflight",
        "gates",
        "plan-macos",
        "macos-scripts",
        "plan-mutants",
        "mutants",
    ):
        body = "\n" + support.job(name)
        condition = support.header(body, "if") if "\n    if:" in body else "True"
        runs = evaluate(condition, event, results, outputs=outputs)
        if not re.search(r"\b(always|cancelled|failure|success)\(\)", condition):
            # No status function: GitHub adds success(), which a skipped or
            # failed ancestor fails, not only a direct dependency.
            runs = runs and all(results[n] == "success" for n in ancestors(body))
        failed = name == "preflight" and preflight_fails
        results[name] = "skipped" if not runs else "failure" if failed else "success"
    return results


class WindowsClippyJobTests(unittest.TestCase):
    def setUp(self):
        self.body = support.job("windows-clippy")

    def test_lints_every_target_of_both_crates_and_runs_no_test(self):
        self.assertEqual("windows-2025", support.header(self.body, "runs-on"))
        self.assertEqual("20", support.header(self.body, "timeout-minutes"))
        steps = steps_text(self.body)
        # A step that may fail or be skipped would let a warning through, and so
        # would another shell, directory, environment or checked-out ref.
        self.assertNotIn("continue-on-error", self.body)
        self.assertNotIn("\n    defaults:", self.body)
        self.assertNotRegex(
            steps,
            re.compile(r"^ +(?:- )?(?:if|shell|working-directory|env|ref):", re.M),
        )
        commands = re.findall(r"^ +(?:- )?run: (.+)$", steps, re.M)
        self.assertEqual(
            [
                "rustup toolchain install",
                "cargo clippy --locked --workspace --all-targets -- -D warnings",
                "cargo clippy --locked --workspace --all-targets"
                " --manifest-path desktop/Cargo.toml --target-dir target/desktop"
                " -- -D warnings",
            ],
            commands,
        )
        # The Rust gate's own commands, so neither side changes alone.
        gate = re.sub(r"\\\n +", "", (ROOT / "scripts/test.sh").read_text())
        _, root, desktop = commands
        root = root.replace(" -- ", ' --manifest-path "$ROOT/Cargo.toml" -- ')
        self.assertIn(f"gate --lane rust clippy {root}\n", gate)
        desktop = desktop.replace("desktop/Cargo.toml", '"$manifest"')
        desktop = desktop.replace("target/desktop", '"$target"')
        self.assertIn(f"{desktop} && ", gate)

    def test_replaces_the_linux_linker_flag(self):
        env = support.section(self.body, "\n    env:\n", "\n    steps:", "env")
        self.assertEqual("RUSTFLAGS: -C target-feature=+crt-static", env.strip())

    def test_runs_whenever_the_gate_lanes_do(self):
        # `check` needs success from both, and `ConditionModelTests` drives
        # the `gates` condition through `simulate()`. The one clause added
        # skips a pull request from a fork's main, which the gates refuse.
        gates = support.header(support.job("gates"), "if").removesuffix(" }}")
        fork_main = (
            "(github.event_name != 'pull_request'"
            " || github.event.pull_request.head.repo.full_name == github.repository"
            " || github.event.pull_request.head.ref != 'main')"
        )
        self.assertEqual(
            f"{gates} && {fork_main} }}}}", support.header(self.body, "if")
        )

    def test_skips_a_pull_request_from_a_forks_main(self):
        condition = support.header(self.body, "if")
        passed = {"preflight": "success"}
        fork = {"head.repo.full_name": "fork"}
        self.assertFalse(
            evaluate(
                condition, "pull_request", passed, pull=fork | {"head.ref": "main"}
            )
        )
        self.assertTrue(
            evaluate(
                condition, "pull_request", passed, pull=fork | {"head.ref": "topic"}
            )
        )
        self.assertTrue(
            evaluate(condition, "pull_request", passed, pull={"head.ref": "main"})
        )

    def test_the_aggregate_requires_it(self):
        self.assertEqual({"preflight"}, support.needs_of(self.body))
        body = support.job("check")
        self.assertIn("windows-clippy", support.needs_of(body))
        self.assertIn("| windows-clippy |", body)
        self.assertIn("WINDOWS: ${{ needs.windows-clippy.result }}", body)


class ConditionModelTests(unittest.TestCase):
    def test_needs_ignore_comments_and_blank_lines(self):
        for indent in ("    ", "      "):
            with self.subTest(indent=indent):
                body = (
                    "    needs:  # direct dependencies\n"
                    f"{indent}- gates\n\n"
                    f"{indent}# - mutants\n"
                    f"{indent}- macos-scripts\n"
                    "    runs-on: ubuntu-24.04\n"
                )
                self.assertEqual(support.needs_of(body), {"gates", "macos-scripts"})

    def test_a_pull_request_runs_everything_when_the_evidence_holds(self):
        self.assertEqual(
            {
                "preflight": "success",
                "gates": "success",
                "plan-macos": "success",
                "macos-scripts": "success",
                "plan-mutants": "success",
                "mutants": "success",
            },
            simulate("pull_request"),
        )

    def test_a_failed_preflight_starts_nothing_else(self):
        self.assertEqual(
            {
                "preflight": "failure",
                "gates": "skipped",
                "plan-macos": "skipped",
                "macos-scripts": "skipped",
                "plan-mutants": "skipped",
                "mutants": "skipped",
            },
            simulate("pull_request", preflight_fails=True),
        )

    def test_push_and_merge_group_still_run_the_gates(self):
        for event in ("push", "merge_group"):
            results = simulate(event)
            self.assertEqual("skipped", results["preflight"], event)
            self.assertEqual("success", results["gates"], event)
            self.assertEqual("success", results["macos-scripts"], event)
            self.assertEqual("skipped", results["mutants"], event)

    def test_a_schedule_runs_no_gates(self):
        self.assertEqual("skipped", simulate("schedule")["gates"])

    def test_a_cancelled_run_starts_no_gates(self):
        gates = support.header(support.job("gates"), "if")
        self.assertFalse(
            evaluate(gates, "pull_request", {"preflight": "success"}, cancelled=True)
        )


class MacosScriptsTests(unittest.TestCase):
    suites = (
        "tests/test_fetch_gate_note.py",
        "tests/test_interview_run_budget.py",
        "tests/test_interactive_review_hook.py",
    )

    def run_plan(self, repo, base, event="pull_request", **env):
        step = support.step(support.job("plan-macos"), "Detect changes that need macOS")
        output = repo / ".git/output"
        output.write_text("")
        done = subprocess.run(
            [*support.actions_shell(step), "-c", support.run_block(step)],
            cwd=repo,
            env=dict(
                support.GIT_ENV,
                BASE=base,
                GITHUB_EVENT_NAME=event,
                GITHUB_OUTPUT=str(output),
                **env,
            ),
            capture_output=True,
            text=True,
        )
        return done, output.read_text()

    def test_shallow_checkout_fetches_only_the_event_base(self):
        with tempfile.TemporaryDirectory() as scratch:
            origin = Path(scratch)
            support.scratch_repo(origin)
            support.commit_files(origin, {"README.md": "older"})
            base = support.commit_files(origin, {"README.md": "base"})
            support.git(origin, "tag", "base-tag")
            support.commit_files(origin, {"scripts/tool": "changed"})
            support.commit_files(origin, {"README.md": "head"})
            repo = origin / "checkout"
            support.git(origin, "clone", "--depth=2", origin.as_uri(), repo)
            support.git(repo, "config", "remote.origin.tagOpt", "--tags")
            done, output = self.run_plan(repo, base, event="merge_group")
            self.assertEqual(done.returncode, 0, done.stderr)
            self.assertEqual(output, "needed=true\n")
            self.assertEqual(support.git(repo, "rev-list", "--count", base), "1")
            self.assertEqual(support.git(repo, "tag"), "")

    def test_a_pull_request_ignores_what_main_gained_since_the_event_base(self):
        self.assertIn("          fetch-depth: 2\n", support.job("plan-macos"))
        for path, needed in (("README.md", "false"), ("scripts/other", "true")):
            with self.subTest(path=path), tempfile.TemporaryDirectory() as scratch:
                origin = Path(scratch)
                support.scratch_repo(origin)
                base = support.commit_files(origin, {"docs.md": "base"})
                support.git(origin, "checkout", "-q", "-b", "topic")
                support.commit_files(origin, {path: "changed"})
                support.git(origin, "checkout", "-q", "-b", "merged", base)
                support.commit_files(origin, {"scripts/tool": "changed on main"})
                support.git(origin, "merge", "-q", "--no-ff", "-m", "merge", "topic")
                for depth, code, expected in (
                    (2, 0, f"needed={needed}\n"),
                    # Without its first parent the merge cannot be judged.
                    (1, 128, ""),
                ):
                    repo = origin / f"checkout-{depth}"
                    support.git(
                        origin, "clone", f"--depth={depth}", origin.as_uri(), repo
                    )
                    done, output = self.run_plan(repo, base)
                    self.assertEqual(done.returncode, code, done.stderr)
                    self.assertEqual(output, expected)

    def test_push_checks_scripts_since_the_last_release(self):
        with tempfile.TemporaryDirectory() as scratch:
            origin = Path(scratch)
            support.scratch_repo(origin)
            published = support.commit_files(origin, {"README.md": "base"})
            before = support.commit_files(origin, {"scripts/tool": "changed"})
            support.commit_files(origin, {"README.md": "head"})
            repo = origin / "checkout"
            support.git(origin, "clone", "--depth=1", origin.as_uri(), repo)
            support.git(repo, "tag", "latest")
            for latest, needed in (
                (None, "true"),
                (published, "true"),
                (before, "false"),
            ):
                with self.subTest(latest=latest):
                    if latest:
                        support.git(origin, "tag", "-f", "latest", latest)
                    done, output = self.run_plan(repo, before, event="push")
                    self.assertEqual(done.returncode, 0, done.stderr)
                    self.assertEqual(output, f"needed={needed}\n")

    def test_change_detection_uses_the_tested_tree_and_fails_on_a_bad_base(self):
        body = support.job("plan-macos")
        step = support.step(body, "Detect changes that need macOS")
        self.assertIn("        id: diff", step.splitlines())
        self.assertIn("BASE: ${{ github.event.merge_group.base_sha }}", step)
        self.assertIn("needed: ${{ steps.diff.outputs.needed }}", body)
        with tempfile.TemporaryDirectory() as scratch:
            repo = Path(scratch)
            support.scratch_repo(repo)
            support.commit_files(repo, {"README.md": "base"})
            for path in (
                *self.suites,
                "scripts/sub/tool",
                "tests/support.py",
                "tests/stubs/fetch-gate-note/git.sh",
                "tests/stubs/interview-run-budget/guard-driver.cjs",
                ".claude/skills/codetrial-review/workbench.py",
                "package.json",
                "package-lock.json",
                ".editorconfig",
                ".shellcheckrc",
                ".github/workflows/check.yml",
                "web/vendor/prettier/FETCH",
                "web/vendor/SHA256SUMS",
                "README.md",
                None,
            ):
                with self.subTest(path=path):
                    if path:
                        base = support.git(repo, "rev-parse", "HEAD")
                        support.commit_files(repo, {path: "changed"})
                    else:
                        base = "missing"
                    done, output = self.run_plan(repo, base, event="merge_group")
                    if path is None:
                        self.assertNotEqual(done.returncode, 0)
                        self.assertEqual(output, "")
                    else:
                        self.assertEqual(done.returncode, 0, done.stderr)
                        needed = "false" if path == "README.md" else "true"
                        self.assertEqual(output, f"needed={needed}\n")

    def test_a_failed_comparison_fails_the_plan(self):
        # The base is present, so only the comparison itself can fail.
        with tempfile.TemporaryDirectory() as scratch:
            repo = Path(scratch)
            support.scratch_repo(repo)
            base = support.commit_files(repo, {"README.md": "base"})
            support.commit_files(repo, {"scripts/tool": "changed"})
            stubs = repo / ".git/stubs"
            stubs.mkdir()
            support.write_executable(
                stubs / "git",
                "#!/bin/sh\n"
                '[ "$1" != diff ] || { echo "stub: diff failed" >&2; exit 128; }\n'
                f'exec {shlex.quote(shutil.which("git"))} "$@"\n',
            )
            path = f"{stubs}{os.pathsep}{support.GIT_ENV['PATH']}"
            for event in ("pull_request", "merge_group"):
                with self.subTest(event=event):
                    done, output = self.run_plan(repo, base, event, PATH=path)
                    self.assertNotEqual(done.returncode, 0)
                    self.assertEqual(done.stderr, "stub: diff failed\n")
                    self.assertEqual(output, "")

    def test_mac_runs_each_suite_and_stops_on_failure(self):
        job = support.job("macos-scripts")
        step = support.step(job, "Run the macOS script suites")
        install = support.step(job, "Install node dependencies")
        self.assertRegex(install, r"(?m)^ +run: npm ci\b")
        fetch = support.step(job, "Fetch the vendored assets")
        self.assertRegex(fetch, r"(?m)^ +run: \./scripts/fetch-vendor\.sh$")
        self.assertLess(job.index(install), job.index(fetch))
        self.assertLess(job.index(fetch), job.index(step))
        limits = re.findall(r"(?m)^        timeout-minutes: (\d+)$", job)
        self.assertEqual(len(limits), len(re.findall(r"(?m)^      - ", job)))
        self.assertLess(
            sum(map(int, limits)), int(support.header(job, "timeout-minutes"))
        )
        # Any of these keys lets a job pass without testing this tree.
        for each in (job, support.job("plan-macos"), support.job("check")):
            self.assertNotRegex(each, r"(?m)^ +(?:continue-on-error|ref):")
        for each in (install, fetch, step):
            self.assertNotRegex(each, r"(?m)^ +if:")
        runner = "scripts/run-python-tests.py"
        calls = [
            f"{runner} {self.suites[0]}",
            f"{runner} --processes --jobs 1 {self.suites[1]}",
            f"{runner} {self.suites[2]}",
        ]
        stubs = """
            timeout() { :; }
            python3() { echo "$*" >&2; [ "$*" != "$FAIL" ]; }
        """
        for fail in ("", *calls):
            with self.subTest(fail=fail):
                done = subprocess.run(
                    [
                        *support.actions_shell(step),
                        "-c",
                        stubs + support.run_block(step),
                    ],
                    env=dict(os.environ, FAIL=fail),
                    capture_output=True,
                    text=True,
                )
                self.assertEqual(done.returncode, 1 if fail else 0, done.stderr)
                expected = calls[: calls.index(fail) + 1] if fail else calls
                self.assertEqual(done.stderr.splitlines(), expected)

        # Without a timeout tool, the fetch gate suite skips itself and passes.
        stubs = "command() { false; }; brew() { :; }; python3() { echo ran; }\n"
        done = subprocess.run(
            [*support.actions_shell(step), "-c", stubs + support.run_block(step)],
            capture_output=True,
            text=True,
        )
        self.assertNotEqual(done.returncode, 0)
        self.assertEqual(done.stdout, "")

    def test_mac_runs_only_if_planned_and_check_waits_for_both_jobs(self):
        for event in ("schedule", "workflow_dispatch"):
            self.assertEqual("skipped", simulate(event)["plan-macos"])
        plan = support.job("plan-macos")
        self.assertIn("preflight", support.needs_of(plan))
        # Both platform jobs answer the same events and skip a fork's main.
        self.assertEqual(
            support.header(support.job("windows-clippy"), "if"),
            support.header(plan, "if"),
        )
        job = support.job("macos-scripts")
        self.assertEqual(support.header(job, "runs-on"), "macos-15")
        self.assertIn("plan-macos", support.needs_of(job))
        for needed in ("true", "false", ""):
            for result in ("success", "failure", "skipped"):
                runs = evaluate(
                    support.header(job, "if"),
                    "merge_group",
                    {"plan-macos": result},
                    outputs={"plan-macos.needed": needed},
                )
                self.assertEqual(runs, result == "success" and needed == "true")
        self.assertFalse(
            evaluate(
                support.header(job, "if"),
                "merge_group",
                {"plan-macos": "success"},
                cancelled=True,
                outputs={"plan-macos.needed": "true"},
            )
        )
        check = support.job("check")
        self.assertLessEqual({"plan-macos", "macos-scripts"}, support.needs_of(check))
        self.assertIn("MACOS: ${{ needs.macos-scripts.result }}", check)
        self.assertIn("MACOS_PLAN: ${{ needs.plan-macos.result }}", check)
        self.assertIn("MACOS_NEEDED: ${{ needs.plan-macos.outputs.needed }}", check)


class AggregatePreflightTests(unittest.TestCase):
    """Run the aggregate job's own script over preflight results."""

    def test_only_check_can_warn_about_an_unverified_macos_run(self):
        release = support.header(support.job("release"), "if")
        states = (
            "success",
            "failure",
            "skipped",
            "cancelled",
            "abandoned",
            "timed_out",
            "",
        )
        for plan, result, needed in product(states, states, ("true", "false", "")):
            with self.subTest(plan=plan, macos=result, needed=needed):
                passed = plan == "success" and (result, needed) in (
                    ("success", "true"),
                    ("skipped", "false"),
                )
                warning = (
                    plan == "success"
                    and needed == "true"
                    and result in ("abandoned", "cancelled")
                )
                done = support.run_check(
                    MACOS=result, MACOS_PLAN=plan, MACOS_NEEDED=needed
                )
                self.assertEqual(done.returncode, 0 if passed or warning else 1)
                self.assertEqual("::warning::" in done.stdout, warning)
                results = {
                    "gates": "success",
                    "audit": "success",
                    "build": "success",
                    "windows-clippy": "success",
                    "plan-macos": plan,
                    "macos-scripts": result,
                }
                outputs = {"plan-macos.needed": needed}
                self.assertEqual(
                    evaluate(release, "push", results, outputs=outputs), passed
                )

    def test_unassigned_macos_job_names_the_job_to_retry(self):
        for result in ("abandoned", "cancelled"):
            with self.subTest(result=result):
                done = support.run_check(MACOS=result)
                self.assertIn(f"::warning::macOS scripts: {result}", done.stdout)
                self.assertNotIn("::error::", done.stdout)
                self.assertIn("unverified", done.stdout)
                self.assertIn("re-run macos-scripts", done.stdout)
                self.assertIn("maintainer", done.stdout)
        failed = support.run_check(MACOS="failure")
        self.assertNotIn("re-run", failed.stdout)

    def test_success_and_skipped_pass(self):
        for result in ("success", "skipped"):
            self.assertEqual(0, support.run_check(PREFLIGHT=result).returncode, result)

    def test_a_failed_preflight_names_the_evidence_check(self):
        # The gates are skipped behind it, so its message has to come first.
        done = support.run_check(PREFLIGHT="failure", GATES="skipped")
        self.assertEqual(1, done.returncode)
        self.assertIn("evidence", done.stdout.lower())

    def test_a_cancelled_preflight_fails(self):
        done = support.run_check(PREFLIGHT="cancelled", GATES="skipped")
        self.assertEqual(1, done.returncode)

    def test_a_failed_audit_job_fails_check_and_names_the_pins(self):
        done = support.run_check(AUDIT="failure")
        self.assertEqual(1, done.returncode)
        self.assertIn("avatar pin", done.stdout)

    def test_only_a_windows_clippy_success_passes(self):
        for result in ("failure", "skipped", "cancelled"):
            done = support.run_check(WINDOWS=result)
            self.assertEqual(1, done.returncode, result)
            self.assertIn("windows clippy", done.stdout.lower(), result)


# The files whose change can make a supported avatar fail to load: the
# descriptors themselves, the download deadline avatar.js gives modelBytes, and
# the scanner that checks them.
PIN_FILES = ("web/avatar/model.js", "web/avatar/avatar.js", "scripts/audit-avatar.mjs")


class AvatarPinScanTests(unittest.TestCase):
    """A pull request that changes a pin is checked against the real asset."""

    def setUp(self):
        self.body = support.job("audit")
        self.step = support.step(self.body, "Verify proposed avatar pins")

    def run_step(self, changed, node_exit=0, parent=True):
        """Run the step over a checkout whose HEAD changes `changed`.

        A stub `node` records what it was asked to run and exits `node_exit`.
        Without `parent` the checkout holds one commit, so the change cannot be
        read.
        """
        with tempfile.TemporaryDirectory() as work:
            repo = Path(work, "repo")
            repo.mkdir()
            support.git(repo, "init", "-q")
            files = {path: "base\n" for path in (*PIN_FILES, "README.md")}
            if parent:
                support.commit_files(repo, files)
            support.commit_files(
                repo, {**files, **{path: "head\n" for path in changed}}
            )
            bin_dir = Path(work, "bin")
            bin_dir.mkdir()
            calls = Path(work, "calls")
            support.write_executable(
                bin_dir / "node",
                f'#!/bin/sh\nprintf "%s\\n" "$*" >> "{calls}"\nexit {node_exit}\n',
            )
            done = subprocess.run(
                [*support.actions_shell(self.step), "-c", support.run_block(self.step)],
                cwd=repo,
                env={
                    **support.GIT_ENV,
                    "PATH": f"{bin_dir}{os.pathsep}{os.environ['PATH']}",
                },
                capture_output=True,
                text=True,
                timeout=30,
            )
            ran = calls.read_text().splitlines() if calls.exists() else []
            return done, ran

    def test_each_file_runs_the_scan_on_the_checkout(self):
        for path in PIN_FILES:
            with self.subTest(path=path):
                done, ran = self.run_step([path])
                self.assertEqual(0, done.returncode, done.stderr)
                self.assertEqual(["scripts/audit-avatar.mjs"], ran)

    def test_a_bad_pin_or_an_incomplete_scan_fails_the_step(self):
        for status in (1, 2):
            with self.subTest(status=status):
                done, ran = self.run_step([PIN_FILES[0]], node_exit=status)
                self.assertNotEqual(0, done.returncode)
                self.assertEqual(1, len(ran))

    def test_an_unrelated_change_skips_the_scan_and_passes(self):
        done, ran = self.run_step(["README.md"])
        self.assertEqual(0, done.returncode, done.stderr)
        self.assertEqual([], ran)

    def test_an_unreadable_change_fails_rather_than_skipping(self):
        done, ran = self.run_step([PIN_FILES[0]], parent=False)
        self.assertNotEqual(0, done.returncode)
        self.assertEqual([], ran)

    def test_runs_only_on_a_pull_request_and_beside_the_dependency_audit(self):
        condition = re.search(r"^        if: (.*)$", self.step, re.M)
        self.assertIsNotNone(condition, "the scan step lost its condition")
        self.assertTrue(evaluate(condition[1], "pull_request", {}))
        # A failed cargo-audit must not hide a bad pin, or the reverse.
        self.assertIn("!cancelled()", condition[1])
        self.assertFalse(evaluate(condition[1], "pull_request", {}, cancelled=True))
        for event in ("push", "merge_group", "schedule", "workflow_dispatch"):
            self.assertFalse(evaluate(condition[1], event, {}), event)

    def test_scans_read_only_and_leaves_tracking_to_the_daily_audit(self):
        self.assertNotIn("\n    permissions:", self.body)
        for word in ("secrets.", "GH_TOKEN", "github.token", "gh ", "--report"):
            self.assertNotIn(word, self.step)


if __name__ == "__main__":
    unittest.main()
