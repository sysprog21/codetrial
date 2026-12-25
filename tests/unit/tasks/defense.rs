#[cfg(unix)]
use std::path::Path;

use serde_json::{Value, json};

use super::*;
#[cfg(unix)]
use crate::tasks::test_support::executable;
use crate::tasks::test_support::rename;

pub(super) const SALT: &[u8] = b"0123456789abcdef";

/// Each attempt draws its bug afresh, so the same student and commit do
/// not always get the same one, and the result names the one drawn.
#[test]
fn each_attempt_draws_its_own_bug() {
    let repo = student_repo("draw");
    let checkout = Checkout::open(repo.path()).unwrap();
    let mut eight = config();
    eight["bugs"] = Value::Array(
        (0..8)
            .map(|n| {
                json!({"task": "4-pipeline", "variant": null, "mutant": format!("m{n}"),
                    "rule": "a rule", "exercise": null})
            })
            .collect(),
    );
    let config = Config::parse(&eight).unwrap();
    let drawn: std::collections::BTreeSet<usize> = (0..40)
        .map(|_| {
            let plan = plan(&config, &checkout).unwrap();
            assert_eq!(plan.bug.mutant, format!("m{}", plan.bug_index));
            plan.bug_index
        })
        .collect();
    assert!(drawn.iter().all(|&index| index < 8));
    // Forty draws of eight all landing on one is 8^-39: a fixed draw.
    assert!(drawn.len() > 1, "every attempt got bug {drawn:?}");
}

pub(super) fn config() -> serde_json::Value {
    json!({
        "course": "ca2026-mycpu",
        "salt": "MDEyMzQ1Njc4OWFiY2RlZg==",
        "lines": 3,
        "tasks": [{"dir": "4-pipeline", "project": "pipeline", "arch": "rv32im_zicsr"}],
        "bugs": [{"task": "4-pipeline", "variant": "Forward", "mutant": "no-flush",
                  "rule": "4.4: a taken branch flushes the younger instructions", "exercise": "4.4"}],
        "specSeconds": 900,
        "modelSeconds": 1200,
        "simSeconds": 120
    })
}

#[test]
fn the_package_object_is_closed_and_bounded() {
    let parsed = Config::parse(&config()).unwrap();
    assert_eq!(parsed.salt_bytes().unwrap(), SALT);
    let refused = |key: &str, value: serde_json::Value| {
        let mut bad = config();
        bad[key] = value;
        Config::parse(&bad).unwrap_err()
    };
    refused("course", json!("other"));
    refused("salt", json!("c2hvcnQ="));
    refused("lines", json!(0));
    refused("simSeconds", json!(1));
    refused("extra", json!(1));
    refused(
        "tasks",
        json!([{"dir": "../x", "project": "p", "arch": "a"}]),
    );
    let mut bad = config();
    bad["bugs"][0]["task"] = json!("2-rv32im");
    Config::parse(&bad).unwrap_err();
    bad = config();
    bad["bugs"][0]["mutant"] = json!("a b");
    Config::parse(&bad).unwrap_err();
}

/// The cases `scripts/problem_bank/task_package.py` is held to as well, so the
/// tool that builds a package and the program that opens it cannot disagree.
#[test]
fn the_defense_object_follows_the_shared_cases() {
    let cases: Vec<Value> =
        serde_json::from_str(include_str!("../../fixtures/task-mode/defense-cases.json")).unwrap();
    assert!(cases.len() > 20);
    for case in cases {
        assert_eq!(
            Config::parse(&case["defense"]).is_ok(),
            case["valid"] == true,
            "{}",
            case["name"]
        );
    }
}

pub(super) use crate::tasks::test_support::Repo;

pub(super) const CPU: &str = "4-pipeline/src/main/scala/mycpu/pipeline/CPU.scala";
pub(super) const HAZARD: &str = "4-pipeline/src/main/scala/mycpu/pipeline/Hazard.scala";

/// Upstream with blanks, then the student's commits that fill them.
pub(super) fn student_repo(label: &str) -> Repo {
    let repo = Repo::new(label);
    repo.write(
        CPU,
        "class CPU {\n  // [CA26: Exercise 4.4] flush\n  ???\n}\n",
    );
    repo.write(
        HAZARD,
        "class Hazard {\n  // [CA26: Exercise 4.2] stall\n  ???\n}\n",
    );
    repo.write("lab-notes.txt", "lab\n");
    let upstream = repo.commit("upstream");
    repo.git(&["update-ref", "refs/remotes/upstream/main", &upstream]);
    repo.write(
        CPU,
        "class CPU {\n  // [CA26: Exercise 4.4] flush\n  io.flush := taken && valid\n  io.next := pc + 4.U\n}\n",
    );
    repo.write("STUDENT_ID", "F74121234\n");
    let first = repo.commit("cpu");
    // A push review asked about the next-PC line already.
    let note = json!({"questions": [{"file": CPU, "quote": "io.next := pc + 4.U"}]});
    repo.git(&[
        "notes",
        "--ref=refs/notes/mycpu-review",
        "add",
        "-m",
        &note.to_string(),
        &first,
    ]);
    repo.write(
        HAZARD,
        "class Hazard {\n  // [CA26: Exercise 4.2] stall\n  io.stall := ex.load && ex.rd === id.rs1\n}\n",
    );
    repo.commit("hazard");
    repo
}

#[test]
fn a_checkout_is_stamped_and_its_unasked_lines_are_the_candidates() {
    let repo = student_repo("stamp");
    let checkout = Checkout::open(repo.path()).unwrap();
    let stamp = checkout.stamp().unwrap();
    assert_eq!(stamp.student_id, "F74121234");
    assert!(!stamp.auditor);
    assert_eq!(stamp.head, repo.git(&["rev-parse", "HEAD"]));
    let candidates: Vec<String> = checkout
        .candidates(&stamp)
        .unwrap()
        .into_iter()
        .map(|c| c.text.trim().to_owned())
        .collect();
    assert_eq!(
        candidates,
        [
            "io.flush := taken && valid",
            "io.stall := ex.load && ex.rd === id.rs1"
        ]
    );

    let plan = plan(&Config::parse(&config()).unwrap(), &checkout).unwrap();
    assert_eq!(plan.lines.len(), 2, "two files, two lines");
    let flush = plan.lines.iter().find(|l| l.file == CPU).unwrap();
    assert_eq!(flush.line, 3);
    assert_eq!(flush.exercise.as_deref(), Some("4.4"));
    assert_eq!(
        flush.changed_line.as_deref(),
        Some("io.flush := taken || valid")
    );
    assert!(edit_matches(flush, "   io.flush := taken || valid "));
    assert!(!edit_matches(flush, "io.flush := taken && valid"));
    assert_eq!(plan.bug.mutant, "no-flush");
}

/// A trace of two 16-bit fields over three cycles from cycle 40.
pub(super) fn trace(records: u64, trailer_records: u64) -> Vec<u8> {
    let header = json!({"first": 40, "record_bytes": 4, "fields": [
        {"name": "core.pc", "bits": 16, "offset": 0, "bytes": 2},
        {"name": "core.stall", "bits": 1, "offset": 2, "bytes": 1},
        {"name": "retire.valid", "bits": 1, "offset": 3, "bytes": 1}]});
    let mut data = header.to_string().into_bytes();
    data.push(b'\n');
    for cycle in 0..records {
        let pc = u16::try_from(0x100 + 4 * cycle).unwrap();
        data.extend(pc.to_le_bytes());
        data.extend([u8::from(cycle == 1), 1]);
    }
    let trailer =
        json!({"records": trailer_records, "end": {"cycles": 99, "instret": 80, "how": "exit=0"}})
            .to_string();
    data.extend(trailer.as_bytes());
    data.extend(u64::try_from(trailer.len()).unwrap().to_le_bytes());
    data.extend(b"OBSEND01");
    data
}

#[test]
fn a_trace_reads_into_the_table_of_its_window() {
    let table = read_trace(&trace(3, 3)).unwrap();
    assert_eq!(table.first, 40);
    assert_eq!(table.fields, ["core.pc", "core.stall", "retire.valid"]);
    assert_eq!(
        table.rows,
        [vec![0x100, 0, 1], vec![0x104, 1, 1], vec![0x108, 0, 1]]
    );
    assert_eq!(table.end["how"], "exit=0");

    read_trace(&trace(3, 2)).unwrap_err();
    let mut cut = trace(3, 3);
    cut.truncate(cut.len() - 3);
    read_trace(&cut).unwrap_err();
    read_trace(b"no header").unwrap_err();
}

#[test]
fn the_first_divergence_is_the_bug_models_cycle_of_the_first_differing_record() {
    let clean =
        "pc=00000000 a\nidle 2\npc=00000004 b\npc=00000008 c\nend cycles=5 instret=3 exit=0\n";
    let same = clean;
    let bug = "pc=00000000 a\nidle 2\npc=00000004 b\nidle 1\npc=0000000c x\nend cycles=6 instret=3 exit=1\n";
    assert_eq!(first_divergence(clean, same), None);
    assert_eq!(first_divergence(clean, bug), Some(5));
    let short = "pc=00000000 a\nend cycles=1 instret=1 exit=0\n";
    assert_eq!(first_divergence(clean, short), Some(3));
    assert_eq!(
        retire_window(bug, 3, 3),
        [
            (3, "pc=00000004 b".to_owned()),
            (5, "pc=0000000c x".to_owned())
        ]
    );
}

/// The retire log is the student's own harness output, so an idle count can
/// be any number: the cycle stays at the last one countable rather than
/// overflowing past it.
#[test]
fn a_retire_log_idle_to_the_last_cycle_does_not_overflow() {
    let log = format!("idle {}\npc=00000000 a\npc=00000004 b\n", u64::MAX);
    assert_eq!(first_divergence(&log, &log), None);
    assert_eq!(
        first_divergence(&log, "pc=00000000 a\n"),
        Some(u64::MAX),
        "the first record is at the last cycle"
    );
}

#[test]
fn an_sbt_run_says_which_specs_failed_or_that_none_ran() {
    let specs = [
        "mycpu.pipeline.HazardSpec".to_owned(),
        "mycpu.pipeline.CPUSpec".to_owned(),
    ];
    let failing = "[info] - stalls *** FAILED ***\n[info] Tests: succeeded 3, failed 1, canceled 0\n[info] *** 1 TEST FAILED ***\n[error] Failed tests:\n[error] \tmycpu.pipeline.HazardSpec\n[error] (pipeline / Test / testOnly) sbt.TestsFailedException: Tests unsuccessful\n";
    assert!(matches!(
        outcome_of(&Ended::Exited(1), failing, &specs),
        Outcome::Tests { failed } if failed == ["mycpu.pipeline.HazardSpec"]
    ));
    let passing = "[info] Tests: succeeded 4, failed 0\n[info] All tests passed.\n";
    assert!(matches!(
        outcome_of(&Ended::Exited(0), passing, &specs),
        Outcome::Tests { failed } if failed.is_empty()
    ));
    let compile = "[error] CPU.scala:3:5: type mismatch\n[error] (pipeline / Compile / compileIncremental) Compilation failed\n";
    assert!(matches!(
        outcome_of(&Ended::Exited(1), compile, &specs),
        Outcome::CompileError
    ));
    assert!(matches!(
        outcome_of(
            &Ended::Exited(1),
            "[error] dependency resolution failed",
            &specs
        ),
        Outcome::TelemetryGap { .. }
    ));
    for (ended, output) in [
        (Ended::Exited(0), "[info] project loaded"),
        (Ended::Exited(1), "[info] Tests: succeeded 3, failed 1"),
    ] {
        assert!(matches!(
            outcome_of(&ended, output, &specs),
            Outcome::TelemetryGap { .. }
        ));
    }
    // A failing exit that names none of the specs asked for says nothing.
    let other = "[info] Tests: succeeded 1, failed 1\n[error] Failed tests:\n[error] \tmycpu.pipeline.OtherSpec\n";
    assert!(matches!(
        outcome_of(&Ended::Exited(1), other, &specs),
        Outcome::TelemetryGap { reason } if reason == "unclassified sbt failure"
    ));
    assert!(matches!(
        outcome_of(&Ended::Timeout, failing, &specs),
        Outcome::TelemetryGap { .. }
    ));
}

/// Stand-ins for the course's tools: an `sbt` that fails HazardSpec when the
/// stall line no longer reads `&&`, and a `make` that builds a `Vsim` whose
/// bug model retires a different third instruction.
#[cfg(unix)]
fn fake_tools(dir: &Path) -> Tools {
    let sbt = dir.join("sbt");
    std::fs::write(
        &sbt,
        "#!/bin/sh\n[ -f \"$(dirname \"$0\")/compile-error\" ] && { echo '[error] Hazard.scala: type mismatch'; echo '[error] Compilation failed'; exit 1; }\n[ -f build/sw/mycpu/rv32im_zicsr/fib.elf ] || { echo 'fib.elf not found: build the programs first'; exit 2; }\nif grep -q 'ex.load && ex.rd' 4-pipeline/src/main/scala/mycpu/pipeline/Hazard.scala || ! echo \"$2\" | grep -q HazardSpec; then\n  echo '[info] Tests: succeeded 2, failed 0'; echo '[info] All tests passed.'; exit 0\nfi\necho '[info] Tests: succeeded 1, failed 1'\necho '[error] Failed tests:'\nprintf '[error] \\tmycpu.pipeline.HazardSpec\\n'\nexit 1\n",
    )
    .unwrap();
    let vsim = r#"#!/usr/bin/env python3
import json, os, struct, sys
a = dict(x[1:].split("=", 1) for x in sys.argv[1:])
bug = os.path.dirname(os.path.abspath(sys.argv[0])).endswith("-no-flush")
third = "pc=0000000c x" if bug else "pc=00000008 c"
open(a["retire-log"], "w").write("pc=00000000 a\npc=00000004 b\nidle 3\n" + third + "\nend cycles=6 instret=3 exit=0\n")
first, count = int(a["obs-start"]), int(a["obs-cycles"])
n = max(0, min(count, 6 - first))
head = {"first": first, "record_bytes": 4, "fields": [{"name": "core.pc", "bits": 32, "offset": 0, "bytes": 4}]}
body = b"".join(struct.pack("<I", 4 * (first + i)) for i in range(n))
trailer = json.dumps({"records": n, "end": {"cycles": 6, "instret": 3, "how": "exit=0"}}).encode()
open(a["obs-trace"], "wb").write(json.dumps(head).encode() + b"\n" + body + trailer + struct.pack("<Q", len(trailer)) + b"OBSEND01")
"#;
    executable(&sbt);
    Tools {
        sbt: sbt.display().to_string(),
        make: fake_make(dir, vsim),
    }
}

/// A `make` that writes `vsim` as `build/t4-forward[-<mutant>]/Vsim`.
#[cfg(unix)]
pub(super) fn fake_make(dir: &Path, vsim: &str) -> String {
    let make = dir.join("make");
    std::fs::write(
        &make,
        format!(
            "#!/bin/sh\nname=t4-forward\nfor a in \"$@\"; do case $a in MUTANT=*) name=$name-${{a#MUTANT=}};; esac; done\nmkdir -p build/$name\ncat > build/$name/Vsim <<'PY'\n{vsim}PY\nchmod +x build/$name/Vsim\n"
        ),
    )
    .unwrap();
    executable(&make);
    make.display().to_string()
}

#[cfg(unix)]
#[test]
fn an_attempt_records_predictions_runs_and_the_bug_claim() {
    let repo = student_repo("attempt");
    for spec in ["HazardSpec", "CPUSpec"] {
        repo.write(
            &format!("4-pipeline/src/test/scala/mycpu/pipeline/{spec}.scala"),
            &format!("package mycpu.pipeline\n\nclass {spec}\n"),
        );
    }
    repo.commit("specs");
    repo.write("build/sw/mycpu/rv32im_zicsr/fib.elf", "");
    let checkout = Checkout::open(repo.path()).unwrap();
    let config = Config::parse(&config()).unwrap();
    let plan = plan(&config, &checkout).unwrap();
    let tools = fake_tools(&repo.path().join("build"));
    let mut attempt = Attempt::new(config, checkout, plan, tools);
    let hazard = attempt
        .plan()
        .lines
        .iter()
        .find(|l| l.file == HAZARD)
        .unwrap()
        .clone();
    let changed = hazard.changed_line.clone().unwrap();
    let hazard_spec = "mycpu.pipeline.HazardSpec".to_owned();
    let both = [hazard_spec.clone(), "mycpu.pipeline.CPUSpec".to_owned()];
    assert_eq!(
        attempt.specs_for(&hazard.id).unwrap(),
        [both[1].clone(), both[0].clone()]
    );
    let clock = || 100;

    // Nothing acts on an item before its overview is read and it is opened.
    assert_eq!(
        attempt
            .run_specs(&hazard.id, &changed, &both, &clock)
            .unwrap_err(),
        "item_not_begun"
    );
    assert_eq!(
        attempt.predict(&hazard.id, vec![], "x", 95).unwrap_err(),
        "item_not_begun"
    );
    assert_eq!(
        attempt.predict_no_compile(&hazard.id, "x", 95).unwrap_err(),
        "item_not_begun"
    );
    assert_eq!(attempt.begin("q9", 90).unwrap_err(), "item_unknown");
    let view = attempt.panel_view(&Hints::default(), true);
    assert_eq!(view["lines"][0]["begun"], false);
    assert_eq!(view["bugBegun"], false);
    assert!(attempt.begin(&hazard.id, 90).unwrap());
    let view = attempt.panel_view(&Hints::default(), true);
    let opened = view["lines"]
        .as_array()
        .unwrap()
        .iter()
        .find(|line| line["id"] == hazard.id.as_str())
        .unwrap();
    assert_eq!(opened["begun"], true);
    let kept = attempt.facts();
    let kept_item = kept["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["id"] == hazard.id.as_str())
        .unwrap();
    assert_eq!(
        kept_item["begunAt"], 90,
        "the result says when it was opened"
    );
    assert!(kept["bug"]["begunAt"].is_null());
    assert!(!attempt.begin(&hazard.id, 91).unwrap(), "opened once");
    assert_eq!(attempt.begun_at(&hazard.id), Some(90));

    assert_eq!(
        attempt
            .run_specs(&hazard.id, &changed, &both, &clock)
            .unwrap_err(),
        "prediction_required"
    );
    assert_eq!(
        attempt
            .predict(&hazard.id, vec!["mycpu.Other".to_owned()], "x", 10)
            .unwrap_err(),
        "spec_unknown"
    );
    attempt
        .predict(
            &hazard.id,
            vec![hazard_spec.clone()],
            "the load-use stall goes",
            11,
        )
        .unwrap();
    assert_eq!(
        attempt.check_run(
            &hazard.id,
            &changed,
            &[hazard_spec.clone(), hazard_spec.clone()]
        ),
        Err("spec_unknown")
    );
    assert_eq!(
        attempt
            .run_specs(&hazard.id, &hazard.quote, &both, &clock)
            .unwrap_err(),
        "edit_mismatch"
    );
    let run = attempt
        .run_specs(&hazard.id, &changed, &both, &clock)
        .unwrap();
    assert!(
        matches!(&run.outcome, Outcome::Tests { failed } if *failed == std::slice::from_ref(&hazard_spec))
    );
    assert_eq!(run.matched, Some(true));
    assert_eq!(run.prediction.at, 11);
    assert_eq!(
        attempt
            .run_specs(&hazard.id, &changed, &both, &clock)
            .unwrap_err(),
        "prediction_required",
        "a prediction answers one run"
    );
    attempt
        .predict(&hazard.id, Vec::new(), "nothing fails", 12)
        .unwrap();
    let wrong = attempt
        .run_specs(&hazard.id, &changed, &both, &clock)
        .unwrap();
    assert_eq!(wrong.matched, Some(false));
    assert!(!wrong.conclusive);
    attempt
        .predict(&hazard.id, vec![hazard_spec], "the stall goes", 13)
        .unwrap();
    let cpu_only = [both[1].clone()];
    assert_eq!(
        attempt
            .run_specs(&hazard.id, &changed, &cpu_only, &clock)
            .unwrap_err(),
        "prediction_unrun",
        "a run must include every spec the prediction names"
    );
    attempt
        .predict(&hazard.id, Vec::new(), "nothing fails", 14)
        .unwrap();
    let partial = attempt
        .run_specs(&hazard.id, &changed, &cpu_only, &clock)
        .unwrap();
    assert_eq!(partial.matched, Some(true));
    assert!(!partial.conclusive, "one passing spec shows nothing");
    for at in 15..18 {
        attempt
            .predict(&hazard.id, Vec::new(), "nothing fails", at)
            .unwrap();
        attempt
            .run_specs(&hazard.id, &changed, &cpu_only, &clock)
            .unwrap();
    }
    attempt
        .predict(&hazard.id, Vec::new(), "nothing fails", 18)
        .unwrap();
    assert_eq!(
        attempt
            .run_specs(&hazard.id, &changed, &cpu_only, &clock)
            .unwrap_err(),
        "run_limit",
        "at most {MAX_RUNS_PER_ITEM} runs an item"
    );
    // The prediction that could not run is still in the record.
    assert_eq!(
        attempt.facts()["items"]
            .as_array()
            .unwrap()
            .iter()
            .find(|i| i["id"] == hazard.id.as_str())
            .unwrap()["pendingPrediction"]["at"],
        18
    );
    assert_eq!(repo.git(&["status", "--porcelain", "--", "4-pipeline"]), "");

    // A change that breaks the build is a prediction like any other.
    let flush = attempt
        .plan()
        .lines
        .iter()
        .find(|l| l.file == CPU)
        .unwrap()
        .clone();
    let flushed = flush.changed_line.clone().unwrap();
    let marker = repo.path().join("build/compile-error");
    std::fs::write(&marker, "").unwrap();
    attempt.begin(&flush.id, 18).unwrap();
    attempt
        .predict(&flush.id, Vec::new(), "nothing fails", 19)
        .unwrap();
    let missed = attempt
        .run_specs(&flush.id, &flushed, &cpu_only, &clock)
        .unwrap();
    assert!(matches!(missed.outcome, Outcome::CompileError));
    assert_eq!(
        missed.matched,
        Some(false),
        "it predicted a build that works"
    );
    attempt
        .predict_no_compile(&flush.id, "the types no longer agree", 20)
        .unwrap();
    assert!(!attempt.prediction(&flush.id).unwrap().compiles);
    let broke = attempt
        .run_specs(&flush.id, &flushed, &cpu_only, &clock)
        .unwrap();
    assert_eq!(broke.matched, Some(true));
    assert!(broke.conclusive, "a build that fails as predicted shows it");
    std::fs::remove_file(&marker).unwrap();

    let brief = serde_json::to_string(&attempt.bug_brief()).unwrap();
    assert!(!brief.contains("no-flush") && !brief.contains("flushes"));
    assert_eq!(attempt.build_models(|| true).unwrap_err(), "item_not_begun");
    assert_eq!(
        attempt
            .simulate(Model::Bug, "fib.elf", 0, 8, 20)
            .unwrap_err(),
        "item_not_begun"
    );
    assert_eq!(
        attempt
            .claim_bug("fib.elf", 3, "s", "r", "4.4", 20)
            .unwrap_err(),
        "item_not_begun",
        "no claim before the bug item's overview is read"
    );
    assert!(attempt.begin("bug", 20).unwrap());
    assert_eq!(
        attempt.panel_view(&Hints::default(), true)["bugBegun"],
        true
    );
    assert_eq!(attempt.facts()["bug"]["begunAt"], 20);
    assert_eq!(
        attempt
            .simulate(Model::Bug, "fib.elf", 0, 8, 20)
            .unwrap_err(),
        "model_not_built"
    );

    // An attempt that ends during the builds starts no further one, and a later
    // build makes only the model still missing.
    let asked = std::cell::Cell::new(0);
    let stopped = attempt.build_models(|| {
        asked.set(asked.get() + 1);
        asked.get() == 1
    });
    assert_eq!(stopped.unwrap_err(), "defense_closed");
    assert!(!attempt.bug_brief().built, "one model of two");
    attempt.build_models(|| true).unwrap();
    assert!(attempt.bug_brief().built);
    assert_eq!(
        attempt
            .simulate(Model::Bug, "../fib.elf", 0, 8, 20)
            .unwrap_err(),
        "program_unknown"
    );
    let clean = attempt
        .simulate(Model::Clean, "fib.elf", 0, 1000, 21)
        .unwrap();
    assert_eq!(clean.count, MAX_WINDOW);
    assert_eq!(clean.retire.len(), 3);
    assert_eq!(
        attempt
            .claim_bug("fib.elf", 5, "s", "r", "4.4", 21)
            .unwrap_err(),
        "claim_unrun",
        "a claim needs the program run on both models"
    );
    let bug = attempt.simulate(Model::Bug, "fib.elf", 4, 2, 22).unwrap();
    assert_eq!(bug.retire, [(5, "pc=0000000c x".to_owned())]);
    assert_eq!(bug.table.as_ref().unwrap().rows, [vec![16], vec![20]]);

    assert_eq!(
        attempt
            .claim_bug("other.elf", 7, "s", "r", "4.4", 29)
            .unwrap_err(),
        "program_unknown"
    );
    // At the slack's edge: the first divergence is cycle 5.
    let claim = attempt
        .claim_bug(
            "fib.elf",
            5 + CYCLE_SLACK,
            "id.flush",
            "a taken branch flushes",
            "Exercise 4.4.",
            30,
        )
        .unwrap();
    assert_eq!(claim.first_divergence, Some(5));
    assert_eq!(claim.cycle_close, Some(true));
    assert_eq!(claim.exercise_matches, Some(true));
    assert_eq!(
        attempt
            .claim_bug("fib.elf", 40, "x", "y", "4.2", 31)
            .unwrap_err(),
        "claim_final",
        "a second claim could probe the first one's checks"
    );
    let shown = attempt.panel_view(&Hints::default(), true).to_string();
    assert!(shown.contains("Exercise 4.4."));
    for hidden in [
        "firstDivergence",
        "cycleClose",
        "exerciseMatches",
        "no-flush",
        "flushes the younger",
    ] {
        assert!(!shown.contains(hidden), "the panel shows {hidden}");
    }

    // The first run of the hazard item confirmed, conclusively, the failure it
    // predicted: later runs, made after seeing it, change nothing. The other
    // item never ran. A claim that matches both checks earns 3.
    let explanations = json!([
        {"item": hazard.id, "rating": 3, "account": 3, "reason": "named the stall and its cycle", "evidence": []}
    ]);
    let section = record(&attempt, &explanations, &Hints::default(), true);
    let items = section["items"].as_array().unwrap();
    let ran = items
        .iter()
        .find(|i| i["id"] == hazard.id.as_str())
        .unwrap();
    assert_eq!(ran["explain"]["suggestedMark"], 3);
    assert_eq!(ran["predict"]["suggestedMark"], 3);
    assert_eq!(
        ran["predict"]["runs"].as_array().unwrap().len(),
        MAX_RUNS_PER_ITEM
    );
    let idle = items
        .iter()
        .find(|i| i["id"] != hazard.id.as_str())
        .unwrap();

    // Its first run that said anything did not confirm its prediction; the
    // review gave no account of it, so 1.
    assert_eq!(idle["predict"]["suggestedMark"], 1);
    assert_eq!(idle["explain"]["insufficientReason"], "missing_turns");
    assert_eq!(section["bug"]["suggestedMark"], 3);
    assert_eq!(section["bug"]["bugIndex"], 0);
    let text = section.to_string();
    assert!(!text.contains("no-flush") && !text.contains("flushes the younger"));
    // The student keeps the result, and their bug is the same next time.
    for hidden in ["firstDivergence", "cycleClose", "exerciseMatches"] {
        assert!(!text.contains(hidden), "the result shows {hidden}");
    }
    assert_eq!(section["bug"]["claim"]["exercise"], "Exercise 4.4.");
    assert_eq!(section["marksAreSuggestions"], true);
    assert_eq!(section["marksWithheld"], false);

    // No review came back: what rests on it is null and says why, never a lower
    // mark; what the record alone shows keeps its mark.
    let unreviewed = record(&attempt, &Value::Null, &Hints::default(), true);
    let ran = &unreviewed["items"][0];
    let ran = if ran["id"] == hazard.id.as_str() {
        ran
    } else {
        &unreviewed["items"][1]
    };
    assert_eq!(ran["explain"]["insufficientReason"], "feedback_unavailable");
    assert_eq!(ran["predict"]["suggestedMark"], 3);
    assert_eq!(unreviewed["bug"]["suggestedMark"], 3);

    // An invalid or interrupted attempt is a record with no ratings.
    let ended = record(&attempt, &explanations, &Hints::default(), false);
    assert_eq!(ended["marksWithheld"], true);
    assert_eq!(ended["bug"]["suggestedMark"], json!(null));
    assert!(ended["items"].as_array().unwrap().iter().all(|item| {
        item["explain"]["suggestedMark"].is_null() && item["predict"]["suggestedMark"].is_null()
    }));
}

/// A defense set is admitted only with its attempt prepared over the
/// checkout; the attempt is then the learner's active defense, and Jim's
/// prompt is the examiner's, with the items and without the bug.
#[test]
fn a_defense_is_admitted_with_its_attempt_and_examined_by_jim() {
    use crate::tasks::access::{Admission, TaskService};
    use crate::tasks::test_support::{SITE, assignment, preparation};

    let repo = student_repo("admission");
    let plaintext = json!({"packageVersion": 1, "setId": "mycpu", "setVersion": 1,
        "rules": {"durationMin": 60, "maxHintRungs": 0, "closesAt": null,
            "lookAwaySeconds": 8, "rulesNote": null},
        "defense": config()});
    let set = crate::tasks::package::decode("mycpu", 1, &serde_json::to_vec(&plaintext).unwrap())
        .unwrap();
    let service = TaskService::new();
    service.insert_unlocked(1, SITE, std::sync::Arc::new(set));
    let assignment = assignment("mycpu", 1);
    let defense_config = service.defense_config(1, &assignment).unwrap();

    let refused = service
        .begin_admission(
            1,
            ("learner", 42),
            &assignment,
            TASK_ID,
            "no-slot",
            preparation(),
            100,
        )
        .map(|_| ())
        .unwrap_err();
    assert_eq!(refused.code, "workspace_required");

    let slot = prepare((*defense_config).clone(), repo.path()).unwrap();
    let admission = service
        .begin_admission(
            1,
            ("learner", 42),
            &assignment,
            TASK_ID,
            "with-slot",
            crate::tasks::access::Preparation {
                defense: Some(slot.clone()),
                ..preparation()
            },
            100,
        )
        .unwrap();
    let Admission::New(task) = admission else {
        panic!("a first admission is new")
    };

    // A retried Start is answered from its first admission, before any checkout
    // is prepared again; until that is answered, it waits.
    assert_eq!(
        service
            .replay_admission(1, &assignment, TASK_ID, "with-slot", "python", 101)
            .unwrap_err()
            .code,
        "setup_pending"
    );
    assert!(
        service
            .replay_admission(1, &assignment, TASK_ID, "unknown-key", "python", 101)
            .unwrap()
            .is_none()
    );
    assert!(
        service
            .active_defense(1)
            .is_some_and(|active| active == slot)
    );
    assert!(service.active_defense(2).is_none());
    let prompt = task.prompt(crate::tasks::Phase::Work, None, "").unwrap();
    assert!(prompt.contains("examiner"));
    assert!(!prompt.contains("REACTO"));
    // One examiner policy, from one file: no instructor slot, no second copy.
    assert!(!prompt.contains("INSTRUCTOR PROMPT"));
    assert_eq!(prompt.matches("You are Jim").count(), 1);
    assert!(prompt.contains("whether the change will compile"));
    assert!(
        prompt.contains("Give no hint"),
        "a package with no hints is strict"
    );
    assert!(!prompt.contains("request_defense_hint"));
    assert!(prompt.contains("io.flush := taken && valid"));
    assert!(!prompt.contains("no-flush") && !prompt.contains("flushes the younger"));
    assert!(
        !slot.is_open(),
        "nothing runs before the room says work started"
    );
    slot.set_open(true);
    assert!(slot.is_open());
    slot.note("a prediction".to_owned());
    assert_eq!(slot.take_notes(), ["a prediction"]);
    assert!(slot.take_notes().is_empty());
    // Notes held through a long reply keep only the newest.
    for n in 0..40 {
        slot.note(format!("note {n}"));
    }
    let held = slot.take_notes();
    assert_eq!(held.len(), 16);
    assert_eq!(held.first().map(String::as_str), Some("note 24"));
    assert_eq!(held.last().map(String::as_str), Some("note 39"));

    // The review of a defense rates part a and the account of each item, in
    // order, and a number needs a turn the recognizer returned.
    let mut session = crate::tasks::session::TaskSession::new(task, 100);
    assert!(!session.work_open(), "no work before Start");
    session.start(100);
    assert!(session.work_open());
    assert_eq!(
        session.defense_hint(&slot.items()[0], Some(u64::MAX)),
        Err("hints_none"),
        "Jim's hint tool refuses in a strict defense"
    );
    assert_eq!(session.hint_rungs_used, 0);
    assert_eq!(
        session.answer_tool("request_defense_hint", &json!({"item": slot.items()[0]})),
        json!({"error": "tool unavailable in task mode"}),
        "the room answers the hint tool, never the session alone"
    );
    assert_eq!(HINT_TOOL["name"], "request_defense_hint");
    assert_eq!(HINT_TOOL["parameters"]["required"], json!(["item"]));
    let items = slot.items().to_vec();
    let dimension = json!({"rating": null, "reason": "Too little was said to rate this.",
        "insufficientReason": "missing_turns", "support": "none", "evidence": []});
    let review = |explanations: Value| {
        json!({"dimensions": {"reasoningParticipation": dimension, "implementationOwnership": dimension,
            "testingAndDiagnosis": dimension, "revisionAndImprovement": dimension},
            "gaps": [], "nextActions": [], "explanations": explanations})
    };
    let row = |item: &str, rating: Value| {
        json!({"item": item, "rating": rating, "account": null,
            "reason": "Nothing was said about this line.", "evidence": []})
    };
    let rows: Vec<Value> = items.iter().map(|id| row(id, json!(null))).collect();

    // The review is asked for each row in the shape validation takes: a live
    // model given "turn references" answered bare ids, every row refused.
    let asked = crate::tasks::report::prompt(&session);
    assert!(asked.contains(r#"{"kind": "turn", "id": "turn-3"}"#));
    assert!(asked.contains(&serde_json::to_string(&items).unwrap()));
    let validate = |value: Value| crate::tasks::report::validate(&session, &value, "");
    validate(review(json!(rows))).unwrap();

    // A refused row names its item and the key, for the repair to fix (#744).
    let mut renamed = rows.clone();
    rename(&mut renamed[0], "reason", "why");
    assert_eq!(
        validate(review(json!(renamed))).unwrap_err().0,
        format!(
            r#"defense explanation row {} is missing "reason" and has unknown field "why""#,
            items[0]
        )
    );
    let mut swapped = rows.clone();
    swapped[0]["item"] = json!(items[1]);
    assert_eq!(
        validate(review(json!(swapped))).unwrap_err().0,
        format!("defense explanation row {} names another item", items[0])
    );
    let mut typed = rows.clone();
    typed[0]["evidence"] = json!([{"type": "turn", "id": "turn-3"}]);
    assert_eq!(
        validate(review(json!(typed))).unwrap_err().0,
        format!(
            r#"defense explanation row {} evidence reference is missing "kind" and has unknown field "type""#,
            items[0]
        )
    );

    // A row is told about its keys and its item at once, while a row without an
    // item is told only that it is missing.
    let mut keyed = rows.clone();
    rename(&mut keyed[0], "reason", "why");
    keyed[0]["item"] = json!(items[1]);
    keyed[1].as_object_mut().unwrap().remove("item");
    assert_eq!(
        validate(review(json!(keyed))).unwrap_err().0,
        [
            format!(
                r#"defense explanation row {} is missing "reason" and has unknown field "why""#,
                items[0]
            ),
            format!("defense explanation row {} names another item", items[0]),
            format!(r#"defense explanation row {} is missing "item""#, items[1]),
        ]
        .join("; ")
    );

    // A row's references are read even when its keys or its item are refused.
    let mut both = rows.clone();
    rename(&mut both[0], "reason", "why");
    both[0]["evidence"] = json!([{"type": "turn", "id": "turn-3"}]);
    both[1]["item"] = json!(items[0]);
    both[1]["evidence"] = json!([{"type": "turn", "id": "turn-3"}]);
    let typed = |item: &str| {
        format!(
            r#"defense explanation row {item} evidence reference is missing "kind" and has unknown field "type""#
        )
    };
    assert_eq!(
        validate(review(json!(both))).unwrap_err().0,
        [
            format!(
                r#"defense explanation row {} is missing "reason" and has unknown field "why""#,
                items[0]
            ),
            typed(&items[0]),
            format!("defense explanation row {} names another item", items[1]),
            typed(&items[1]),
        ]
        .join("; ")
    );

    // Every row in one refusal, beside the dimensions: three items and three
    // calls left no call to fix the last row when each refusal named one.
    let mut renamed = rows.clone();
    for row in &mut renamed {
        rename(row, "reason", "why");
    }
    let mut value = review(json!(renamed));
    value["dimensions"]["testingAndDiagnosis"]
        .as_object_mut()
        .unwrap()
        .remove("support");
    let named: Vec<String> = items
        .iter()
        .map(|item| {
            format!(
                r#"defense explanation row {item} is missing "reason" and has unknown field "why""#
            )
        })
        .collect();
    assert_eq!(
        validate(value).unwrap_err().0,
        [
            r#"learning review dimension testingAndDiagnosis is missing "support""#.to_owned(),
            named.join("; "),
        ]
        .join("; ")
    );
    let mut value = review(json!(renamed));
    value["dimensions"]["overall"] = json!({});
    assert_eq!(
        validate(value).unwrap_err().0,
        [
            r#"learning review dimensions has unknown field "overall""#.to_owned(),
            named.join("; "),
        ]
        .join("; "),
        "an unknown dimension does not hide the rows"
    );

    // A row whose shape passed is read for its values beside a row refused for
    // its keys or for its item, which is not.
    let mark = |item: &str| {
        format!("defense explanation row {item}: an explanation mark needs a recognized turn")
    };
    let mut keyed = rows.clone();
    rename(&mut keyed[0], "reason", "why");
    let mut swapped = rows.clone();
    swapped[0]["item"] = json!(items[1]);
    for (mixed, refused) in [
        (
            keyed,
            format!(
                r#"defense explanation row {} is missing "reason" and has unknown field "why""#,
                items[0]
            ),
        ),
        (
            swapped,
            format!("defense explanation row {} names another item", items[0]),
        ),
    ] {
        let mut mixed = mixed;
        for row in &mut mixed {
            row["rating"] = json!(2);
        }
        assert_eq!(
            validate(review(json!(mixed))).unwrap_err().0,
            [refused, mark(&items[1])].join("; ")
        );
    }
    let mut unrecognized = rows.clone();
    for row in &mut unrecognized {
        row["rating"] = json!(2);
    }
    let marks: Vec<String> = items
        .iter()
        .map(|item| {
            format!("defense explanation row {item}: an explanation mark needs a recognized turn")
        })
        .collect();
    assert_eq!(
        validate(review(json!(unrecognized))).unwrap_err().0,
        marks.join("; "),
        "every row's value refusal at once"
    );
    let mut missing = review(json!(rows));
    missing.as_object_mut().unwrap().remove("explanations");
    assert!(
        validate(missing).is_err(),
        "a defense review must rate the items"
    );
    let mut reversed = rows.clone();
    reversed.reverse();
    assert!(
        validate(review(json!(reversed))).is_err(),
        "rows follow the items' order"
    );
    assert!(
        validate(review(json!(rows[..1]))).is_err(),
        "every item has a row"
    );
    let mut numbered = rows.clone();
    numbered[0] = row(&items[0], json!(2));
    assert!(
        validate(review(json!(numbered))).is_err(),
        "a mark needs a recognized turn"
    );
    let mut omitted = rows.clone();
    omitted[0]["evidence"] = json!(null);
    validate(review(json!(omitted))).unwrap();

    // A follow-up is not offered in a defense, whatever Jim asks for.
    assert!(session.targeted_followup("any").is_err());

    // With a recognized turn about the line, a number citing it is taken, one
    // off the scale is not, and nor is one citing a turn not captured.
    session.observe_turn(
        "turn-1",
        "The line holds the stage while the divider is busy.",
        150,
    );
    let validate = |value: Value| crate::tasks::report::validate(&session, &value, "");
    let cited = |rating: Value, turn: &str| {
        let mut rows = rows.clone();
        rows[0] = json!({"item": items[0], "rating": rating, "account": 1,
            "reason": "The learner said what the line decides.",
            "evidence": [{"kind": "turn", "id": turn}]});
        review(json!(rows))
    };
    validate(cited(json!(3), "turn-1")).unwrap();
    assert!(
        validate(cited(json!(4), "turn-1")).is_err(),
        "marks are 0..3"
    );
    assert!(
        validate(cited(json!(3), "turn-9")).is_err(),
        "a turn not captured"
    );
    let mut extra = rows;
    extra[0]["verdict"] = json!("pass");
    assert!(validate(review(json!(extra))).is_err());
    session.feedback(200);
    assert!(!session.work_open(), "frozen work closes the panel");

    // A result made while a request holds the attempt is made from the facts
    // kept after the request before, and says so. This session finished, so its
    // marks are given.
    let held = slot.try_lock().unwrap();
    slot.set_running(true);
    let asked = std::time::Instant::now();
    let ended = crate::tasks::report::ended(&session, "room");
    assert!(
        asked.elapsed() < std::time::Duration::from_secs(5),
        "a run in progress is not waited for"
    );
    slot.set_running(false);
    drop(held);
    assert_eq!(ended["assessmentMode"], "defense");
    assert_eq!(ended["defense"]["runningAtEnd"], true);
    assert_eq!(ended["defense"]["marksWithheld"], false);
    assert_eq!(
        ended["defense"]["items"].as_array().unwrap().len(),
        items.len()
    );
    let free = crate::tasks::report::ended(&session, "room");
    assert_eq!(free["defense"]["runningAtEnd"], false);

    // A short request holding the attempt is waited for, not reported as a run
    // in progress. The lock is released only once the other thread is about to
    // ask, and well after: one that did not wait would have its answer by then.
    let asking = std::sync::Barrier::new(2);
    let briefly = std::thread::scope(|scope| {
        let held = slot.try_lock().unwrap();
        let waiting = scope.spawn(|| {
            asking.wait();
            crate::tasks::report::ended(&session, "room")
        });
        asking.wait();
        std::thread::sleep(std::time::Duration::from_millis(200));
        assert!(!waiting.is_finished(), "the short request is waited for");
        drop(held);
        waiting.join().unwrap()
    });
    assert_eq!(briefly["defense"]["runningAtEnd"], false);
}

/// The panel's requests act on the attempt only while the work is open and
/// no other request holds it, and a prediction that the change will not
/// compile names no failing spec.
#[cfg(unix)]
#[tokio::test(flavor = "multi_thread")]
async fn the_panel_acts_only_on_an_open_attempt_it_holds() {
    use crate::web::defense::{PredictRequest, predict, with_attempt};

    let repo = student_repo("panel");
    repo.write(
        "4-pipeline/src/test/scala/mycpu/pipeline/HazardSpec.scala",
        "package mycpu.pipeline\n\nclass HazardSpec\n",
    );
    repo.commit("specs");
    let slot = prepare(Config::parse(&config()).unwrap(), repo.path()).unwrap();
    let item = slot.items()[0].clone();
    let status = |response: axum::response::Response| response.status().as_u16();
    let request = |body: Value| -> PredictRequest { serde_json::from_value(body).unwrap() };
    let send = |body: Value| {
        let input = request(body);
        with_attempt(slot.clone(), move |attempt, slot| {
            predict(input, attempt, slot)
        })
    };

    let closed = send(json!({"item": item, "fails": [], "how": "nothing fails"})).await;
    assert_eq!(status(closed), 409, "closed before the work starts");
    slot.set_open(true);
    slot.set_items_open(true);

    // Another request holds the attempt, on a thread of its own.
    let (locked, is_locked) = std::sync::mpsc::channel();
    let (release, released) = std::sync::mpsc::channel::<()>();
    let holder = std::thread::spawn({
        let slot = slot.clone();
        move || {
            let _held = slot.try_lock().unwrap();
            locked.send(()).unwrap();
            released.recv().unwrap();
        }
    });
    is_locked.recv().unwrap();
    let busy = send(json!({"item": item, "fails": [], "how": "nothing fails"})).await;
    assert_eq!(status(busy), 409, "busy while another request holds it");
    release.send(()).unwrap();
    holder.join().unwrap();

    // An item acts only once opened; opening it asks Jim for its overview, the
    // first time only.
    let unopened = send(json!({"item": item, "fails": [], "how": "nothing fails"})).await;
    assert_eq!(status(unopened), 409);
    let open = |item: String| {
        let input: crate::web::defense::BeginRequest =
            serde_json::from_value(json!({"item": item})).unwrap();
        with_attempt(slot.clone(), move |attempt, slot| {
            crate::web::defense::begin(input, attempt, slot)
        })
    };
    assert_eq!(status(open("q9".to_owned()).await), 400);
    assert_eq!(status(open(item.clone()).await), 200);
    let opened = slot.take_notes();
    assert_eq!(opened.len(), 1);
    assert!(opened[0].contains("overview"), "{}", opened[0]);
    assert_eq!(status(open(item.clone()).await), 200);
    assert!(
        slot.take_notes().is_empty(),
        "the overview is asked for once"
    );

    // In wrap-up the items are over: no new one opens, an open one stays.
    slot.set_items_open(false);
    assert_eq!(status(open("bug".to_owned()).await), 409);
    assert_eq!(status(open(item.clone()).await), 200);
    assert!(slot.take_notes().is_empty());
    slot.set_items_open(true);

    let spec = slot.try_lock().unwrap().specs_for(&item).unwrap()[0].clone();
    let both = send(json!({"item": item, "fails": [spec], "compiles": false,
        "how": "it will not build"}))
    .await;
    assert_eq!(status(both), 400, "a build that fails runs no spec");
    assert!(slot.take_notes().is_empty());

    let no_build = send(json!({"item": item, "fails": [], "compiles": false,
        "how": "the types no longer match"}))
    .await;
    assert_eq!(status(no_build), 200);
    let notes = slot.take_notes();
    assert_eq!(notes.len(), 1);
    assert!(notes[0].contains("will not compile"), "{}", notes[0]);
    let recorded = slot.try_lock().unwrap().prediction(&item).cloned().unwrap();
    assert!(!recorded.compiles && recorded.fails.is_empty());

    // A replacement connection is told where the panel stands, in the
    // platform's words: the open item and its prediction, never the learner's
    // sentence.
    let progress = slot.progress();
    assert!(
        progress.contains(&format!(
            "{item} opened, a prediction recorded and not yet run"
        )),
        "{progress}"
    );
    assert!(progress.contains("the bug item not opened"), "{progress}");
    assert!(
        !progress.contains("the types no longer match"),
        "{progress}"
    );
}

/// With hints allowed, Jim reserves and gives one after a short answer, and
/// never asks whether one is wanted or calls an answer wrong.
#[test]
fn a_hint_policy_gives_the_hint_without_asking_or_judging() {
    use crate::tasks::{Phase, exercise::Exercise};
    let prompt = Exercise::defense_prompt(Phase::Work, "ITEMS", 2).unwrap();
    assert!(prompt.contains("up to 2 hints"));
    assert!(prompt.contains("without asking whether they want one"));
    assert!(prompt.contains("never that it is wrong or right"));
    assert!(prompt.contains("request_defense_hint"));
    assert!(!prompt.contains("Give no hint"));
}

#[test]
fn every_bug_names_its_mutant_in_the_packages_order() {
    let parsed = Config::parse(&config()).unwrap();
    assert_eq!(parsed.bug_mutants(), ["no-flush"]);
}
