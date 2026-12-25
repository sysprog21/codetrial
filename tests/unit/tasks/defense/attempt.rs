//! The edges of an attempt's runs: the bounds of what it reads, keeps and
//! refuses.

#[cfg(unix)]
use std::path::Path;

use serde_json::json;

use super::tests::trace as obs_trace;
#[cfg(unix)]
use super::tests::{HAZARD, Repo, config, fake_make, student_repo};
use super::*;
#[cfg(unix)]
use crate::tasks::test_support::executable;

#[cfg(unix)]
fn attempt_over(repo: &Repo, config: Config, tools: Tools) -> Attempt {
    let checkout = Checkout::open(repo.path()).unwrap();
    let plan = plan(&config, &checkout).unwrap();
    Attempt::new(config, checkout, plan, tools)
}

/// A model that retires three instructions, the bug model's third differing.
/// A program that reads `long` pads the log with a few megabytes of marks;
/// one that reads `quiet` writes no log, one that reads `blocked` leaves a
/// directory in its place, and one that reads `huge` writes a
/// sparse trace one byte past the largest read back. Each run adds the paths
/// of its log and its program to `paths`.
#[cfg(unix)]
fn vsim(paths: &Path) -> String {
    format!(
        r#"#!/bin/sh
for a; do case $a in +elf=*) elf=${{a#+elf=}};; +retire-log=*) log=${{a#+retire-log=}};; +obs-trace=*) trace=${{a#+obs-trace=}};; esac; done
printf '%s\n%s\n' "$log" "$elf" >> '{paths}'
what=$(cat "$elf")
[ "$what" = quiet ] && exit 0
[ "$what" = blocked ] && mkdir "$log" && exit 0
[ "$what" = huge ] && dd if=/dev/null of="$trace" bs=1 seek=268435457 2>/dev/null
case $0 in *-no-flush/Vsim) third='pc=0000000c x';; *) third='pc=00000008 c';; esac
{{ echo 'pc=00000000 a'; [ "$what" = long ] && yes 'mark padding' | head -n 200000; echo 'pc=00000004 b'; echo "$third"; echo 'end cycles=3 instret=3 exit=0'; }} > "$log"
"#,
        paths = paths.display()
    )
}

/// The tools of the bug item: no `sbt`, and a `make` building `vsim`.
#[cfg(unix)]
fn bug_tools(repo: &Repo) -> Tools {
    let dir = repo.path().join("build");
    std::fs::create_dir_all(&dir).unwrap();
    Tools {
        sbt: "sbt".to_owned(),
        make: fake_make(&dir, &vsim(&dir.join("sim-paths"))),
    }
}

/// What the claim's exercise check says of `said` for the package's 4.4.
#[cfg(unix)]
fn exercise_claimed(label: &str, said: &str) -> Option<bool> {
    let repo = student_repo(label);
    repo.write("build/sw/mycpu/rv32im_zicsr/fib.elf", "");
    let tools = bug_tools(&repo);
    let mut attempt = attempt_over(&repo, Config::parse(&config()).unwrap(), tools);
    attempt.begin("bug", 1).unwrap();
    attempt.build_models(|| true).unwrap();
    for model in [Model::Clean, Model::Bug] {
        attempt.simulate(model, "fib.elf", 0, 8, 2).unwrap();
    }
    let claim = attempt.claim_bug("fib.elf", 2, "s", "r", said, 3).unwrap();
    assert_eq!(claim.first_divergence, Some(2));
    claim.exercise_matches
}

/// The exercise a claim names is the first `<task>.<n>` standing as numbers
/// of their own, whole.
#[cfg(unix)]
#[test]
fn a_claims_exercise_is_the_first_whole_number_it_names() {
    let cases = [
        ("4.4", true),
        ("see .5, then 4.4", true),
        ("x14.4", false),
        ("4.45", false),
    ];
    for (n, (said, matches)) in cases.into_iter().enumerate() {
        assert_eq!(
            exercise_claimed(&format!("exercise-{n}"), said),
            Some(matches),
            "{said}"
        );
    }
}

/// A trace is read back within the bound a retire log has. The harness is
/// built from the student's checkout and writes what it likes in the time a
/// run has; past the bound the run says so instead of holding it in memory.
#[cfg(unix)]
#[test]
fn a_simulation_refuses_a_trace_past_the_bound() {
    let repo = student_repo("sim-huge-trace");
    repo.write("build/sw/mycpu/rv32im_zicsr/huge.elf", "huge");
    let tools = bug_tools(&repo);
    let mut attempt = attempt_over(&repo, Config::parse(&config()).unwrap(), tools);
    attempt.begin("bug", 1).unwrap();
    attempt.build_models(|| true).unwrap();

    let huge = attempt.simulate(Model::Clean, "huge.elf", 0, 8, 2).unwrap();
    assert_eq!(
        huge.error.as_deref(),
        Some("the run's trace is too long to show")
    );
    assert_eq!(huge.table, None);
    assert_eq!(huge.retire.first(), Some(&(0, "pc=00000000 a".to_owned())));
}

/// A log that is there but cannot be read is a failure of the run, not a run
/// that retired nothing.
#[cfg(unix)]
#[test]
fn a_simulation_reports_a_log_it_cannot_read() {
    let repo = student_repo("sim-blocked-log");
    repo.write("build/sw/mycpu/rv32im_zicsr/blocked.elf", "blocked");
    let tools = bug_tools(&repo);
    let mut attempt = attempt_over(&repo, Config::parse(&config()).unwrap(), tools);
    attempt.begin("bug", 1).unwrap();
    attempt.build_models(|| true).unwrap();

    let blocked = attempt
        .simulate(Model::Clean, "blocked.elf", 0, 8, 2)
        .unwrap();
    assert_eq!(
        blocked.error.as_deref(),
        Some("a file the run wrote could not be read")
    );
    assert!(blocked.retire.is_empty());
}

/// A retire log of a few megabytes is read whole, a run that wrote none is
/// not called too long, and every run's files go when they are done with.
#[cfg(unix)]
#[test]
fn a_simulation_reads_its_whole_log_and_leaves_no_files_behind() {
    let repo = student_repo("sim-edges");
    for (name, what) in [
        ("fib.elf", ""),
        ("long.elf", "long"),
        ("quiet.elf", "quiet"),
    ] {
        repo.write(&format!("build/sw/mycpu/rv32im_zicsr/{name}"), what);
    }
    let tools = bug_tools(&repo);
    let mut attempt = attempt_over(&repo, Config::parse(&config()).unwrap(), tools);
    attempt.begin("bug", 1).unwrap();
    assert_eq!(
        attempt
            .simulate(Model::Clean, "other.elf", 0, 8, 1)
            .unwrap_err(),
        "program_unknown",
        "a plain name that was never built"
    );
    attempt.build_models(|| true).unwrap();

    let long = attempt.simulate(Model::Clean, "long.elf", 0, 8, 2).unwrap();
    assert_eq!(long.error, None);
    assert_eq!(long.retire.first(), Some(&(0, "pc=00000000 a".to_owned())));
    let quiet = attempt
        .simulate(Model::Clean, "quiet.elf", 0, 8, 3)
        .unwrap();
    assert_eq!(quiet.error, None, "no log is not a log too long");
    assert!(quiet.retire.is_empty());
    let view = attempt.panel_view(&Hints::default(), true);
    assert_eq!(view["simulations"], 2);
    assert_eq!(view["sims"].as_array().unwrap().len(), 1);
    assert_eq!(view["sims"][0]["program"], "quiet.elf");

    let paths = std::fs::read_to_string(repo.path().join("build/sim-paths")).unwrap();
    let paths: Vec<&Path> = paths.lines().map(Path::new).collect();
    let (log, program) = (paths[0], paths[1]);
    assert!(!log.parent().unwrap().exists(), "a run's files go with it");
    assert!(program.exists(), "the programs stay while the attempt does");
    drop(attempt);
    assert!(!program.parent().unwrap().exists(), "and go with it");
}

/// A model is one this task's build made: another task's, however new, is
/// not taken for it.
#[cfg(unix)]
#[test]
fn a_model_is_only_one_its_task_built() {
    let repo = student_repo("stray-model");
    repo.write("build/sw/mycpu/rv32im_zicsr/fib.elf", "");
    let built = bug_tools(&repo).make;
    let make = repo.path().join("build/make-and-stray");

    // The models this build made are dated in the past so the decoy, made after
    // them, is the newest: a regression that picks by `mtime` alone takes it.
    // `-t` is the date form BSD and GNU `touch` both accept.
    std::fs::write(
        &make,
        format!(
            "#!/bin/sh\n'{built}' \"$@\" || exit\ntouch -t 200001010000 build/t4-forward*/Vsim || exit\nmkdir -p build/t9-stale\nprintf '#!/bin/sh\\nexit 7\\n' > build/t9-stale/Vsim\nchmod +x build/t9-stale/Vsim\n"
        ),
    )
    .unwrap();
    executable(&make);
    let tools = Tools {
        sbt: "sbt".to_owned(),
        make: make.display().to_string(),
    };
    let mut attempt = attempt_over(&repo, Config::parse(&config()).unwrap(), tools);
    attempt.begin("bug", 1).unwrap();
    attempt.build_models(|| true).unwrap();
    let clean = attempt.simulate(Model::Clean, "fib.elf", 0, 8, 2).unwrap();
    assert_eq!(clean.exit, Some(0));
    assert_eq!(clean.retire.len(), 3);
}

/// A model build that could not start, or ran out of time, says which.
#[cfg(unix)]
#[test]
fn a_model_build_that_cannot_finish_says_why() {
    let repo = student_repo("model-error");
    let dir = repo.path().join("build");
    std::fs::create_dir_all(&dir).unwrap();
    let missing = Tools {
        sbt: "sbt".to_owned(),
        make: dir.join("no-such-make").display().to_string(),
    };
    let mut attempt = attempt_over(&repo, Config::parse(&config()).unwrap(), missing);
    attempt.begin("bug", 1).unwrap();
    assert_eq!(
        attempt.build_models(|| true).unwrap_err(),
        "model_build_failed"
    );
    let why = attempt.bug_brief().build_error.unwrap();
    assert!(why.ends_with("not found"), "{why}");
    drop(attempt);

    let slow = dir.join("slow-make");
    std::fs::write(&slow, "#!/bin/sh\nexec sleep 30\n").unwrap();
    executable(&slow);
    let tools = Tools {
        sbt: "sbt".to_owned(),
        make: slow.display().to_string(),
    };
    let mut no_time = Config::parse(&config()).unwrap();
    no_time.model_seconds = 0;
    let mut attempt = attempt_over(&repo, no_time, tools);
    attempt.begin("bug", 1).unwrap();
    assert_eq!(
        attempt.build_models(|| true).unwrap_err(),
        "model_build_failed"
    );
    assert_eq!(
        attempt.bug_brief().build_error.as_deref(),
        Some("the model build timed out")
    );
}

/// The student's line is run at the original's indentation, with every spec
/// it may name, and the build reads the student's `externals/`.
#[cfg(unix)]
#[test]
fn a_line_runs_at_its_indentation_with_the_students_externals() {
    let repo = student_repo("indent");
    for spec in ["HazardSpec", "CPUSpec"] {
        repo.write(
            &format!("4-pipeline/src/test/scala/mycpu/pipeline/{spec}.scala"),
            &format!("package mycpu.pipeline\n\nclass {spec}\n"),
        );
    }
    repo.commit("specs");
    let dir = repo.path().join("build");
    std::fs::create_dir_all(&dir).unwrap();
    let sbt = dir.join("sbt");
    std::fs::write(
        &sbt,
        format!(
            "#!/bin/sh\nprintf '[info] - edited:%s|\\n' \"$(sed -n 3p {HAZARD})\"\nprintf '[info] - env:%s;%s;%s\\n' \"$EXTERNALS\" \"$BOOTCAMP_DIR\" \"${{BOOTCAMP_SRC-unset}}\"\necho '[info] All tests passed.'\n"
        ),
    )
    .unwrap();
    executable(&sbt);
    let tools = Tools {
        sbt: sbt.display().to_string(),
        make: "make".to_owned(),
    };
    let mut attempt = attempt_over(&repo, Config::parse(&config()).unwrap(), tools);
    let hazard = attempt
        .plan()
        .lines
        .iter()
        .find(|l| l.file == HAZARD)
        .unwrap()
        .clone();
    let changed = hazard.changed_line.clone().unwrap();
    let specs = attempt.specs_for(&hazard.id).unwrap();
    attempt.begin(&hazard.id, 1).unwrap();
    attempt
        .predict(&hazard.id, specs.clone(), "every spec fails", 2)
        .unwrap();
    assert_eq!(
        attempt.check_run(
            &hazard.id,
            &changed,
            &["mycpu.pipeline.OtherSpec".to_owned()]
        ),
        Err("spec_unknown")
    );

    let run = attempt
        .run_specs(&hazard.id, &changed, &specs, &|| 3)
        .unwrap();
    assert!(
        run.summary
            .contains("[info] - edited:  io.stall := ex.load || ex.rd === id.rs1|"),
        "{}",
        run.summary
    );
    assert!(
        matches!(&run.outcome, Outcome::Tests { failed } if failed.is_empty()),
        "{:?}",
        run.outcome
    );
    assert_eq!(run.matched, Some(false));
    let root = Checkout::open(repo.path()).unwrap().root().to_path_buf();
    let externals = root.join("externals");
    let bootcamp = std::env::var_os("BOOTCAMP_DIR")
        .filter(|dir| !dir.is_empty())
        .map_or_else(|| externals.join("chisel-bootcamp"), |dir| root.join(dir));
    let env = format!(
        "[info] - env:{};{};\n",
        externals.display(),
        bootcamp.display()
    );
    assert!(run.summary.contains(&env), "{}", run.summary);
}

/// A run whose line cannot be put back takes the worktree with it: the next
/// run, and the models, are built from the student's source, not from what
/// the failed restore left. A directory in the file's place is what stops the
/// restore here, since it does so for root too.
#[cfg(unix)]
#[test]
fn a_line_that_cannot_be_put_back_does_not_reach_the_next_run() {
    let repo = student_repo("unrestored");
    repo.write(
        "4-pipeline/src/test/scala/mycpu/pipeline/HazardSpec.scala",
        "package mycpu.pipeline\n\nclass HazardSpec\n",
    );
    repo.commit("specs");
    repo.write("build/sw/mycpu/rv32im_zicsr/fib.elf", "");
    let sbt = repo.path().join("build/sbt");
    std::fs::write(
        &sbt,
        format!(
            "#!/bin/sh\nprintf '[info] - edited:%s|\\n' \"$(sed -n 3p {HAZARD})\"\necho '[info] All tests passed.'\nonce='{}'\n[ -e \"$once\" ] || {{ : > \"$once\"; rm {HAZARD}; mkdir {HAZARD}; }}\n",
            repo.path().join("build/sabotaged").display()
        ),
    )
    .unwrap();
    executable(&sbt);
    let tools = Tools {
        sbt: sbt.display().to_string(),
        ..bug_tools(&repo)
    };
    let mut attempt = attempt_over(&repo, Config::parse(&config()).unwrap(), tools);
    let hazard = attempt
        .plan()
        .lines
        .iter()
        .find(|l| l.file == HAZARD)
        .unwrap()
        .clone();
    let changed = hazard.changed_line.clone().unwrap();
    let specs = attempt.specs_for(&hazard.id).unwrap();
    attempt.begin("bug", 1).unwrap();
    attempt.build_models(|| true).unwrap();
    attempt.begin(&hazard.id, 1).unwrap();
    for run in ["the run whose restore fails", "the run after it"] {
        attempt
            .predict(&hazard.id, vec![], "nothing fails", 2)
            .unwrap();
        let ran = attempt
            .run_specs(&hazard.id, &changed, &specs, &|| 3)
            .unwrap();
        assert!(
            matches!(&ran.outcome, Outcome::Tests { failed } if failed.is_empty()),
            "{run}: {:?}",
            ran.outcome
        );
        assert!(
            ran.summary.contains("io.stall := ex.load || ex.rd"),
            "{run}"
        );
    }
    assert_eq!(
        attempt
            .simulate(Model::Clean, "fib.elf", 0, 8, 4)
            .unwrap_err(),
        "model_not_built",
        "a model does not outlive the worktree it was built in"
    );
    attempt.build_models(|| true).unwrap();
    let clean = attempt.simulate(Model::Clean, "fib.elf", 0, 8, 5).unwrap();
    assert_eq!(clean.exit, Some(0));
}

/// An edit refused before anything was written, a line the file no longer
/// has, costs that run alone: the worktree and the models built in it stay.
/// The first run says where the worktree is, so the test can take the line.
#[cfg(unix)]
#[test]
fn a_refused_line_keeps_the_worktree() {
    let repo = student_repo("refused");
    repo.write(
        "4-pipeline/src/test/scala/mycpu/pipeline/HazardSpec.scala",
        "package mycpu.pipeline\n\nclass HazardSpec\n",
    );
    repo.commit("specs");
    repo.write("build/sw/mycpu/rv32im_zicsr/fib.elf", "");
    let sbt = repo.path().join("build/sbt");
    let seen = repo.path().join("build/worktree");
    std::fs::write(
        &sbt,
        format!(
            "#!/bin/sh\npwd > '{}'\necho '[info] All tests passed.'\n",
            seen.display()
        ),
    )
    .unwrap();
    executable(&sbt);
    let tools = Tools {
        sbt: sbt.display().to_string(),
        ..bug_tools(&repo)
    };
    let mut attempt = attempt_over(&repo, Config::parse(&config()).unwrap(), tools);
    let hazard = attempt
        .plan()
        .lines
        .iter()
        .find(|l| l.file == HAZARD)
        .unwrap()
        .clone();
    let changed = hazard.changed_line.clone().unwrap();
    let specs = attempt.specs_for(&hazard.id).unwrap();
    attempt.begin("bug", 1).unwrap();
    attempt.build_models(|| true).unwrap();
    attempt.begin(&hazard.id, 1).unwrap();
    let mut run = || {
        attempt
            .predict(&hazard.id, vec![], "nothing fails", 2)
            .unwrap();
        attempt
            .run_specs(&hazard.id, &changed, &specs, &|| 3)
            .unwrap()
            .outcome
            .clone()
    };
    assert!(matches!(run(), Outcome::Tests { .. }));
    let dir = std::fs::read_to_string(&seen).unwrap();
    std::fs::write(Path::new(dir.trim()).join(HAZARD), "").unwrap();
    let refused = run();
    assert!(
        matches!(&refused, Outcome::TelemetryGap { reason } if reason == "no such line"),
        "{refused:?}"
    );
    let clean = attempt.simulate(Model::Clean, "fib.elf", 0, 8, 4).unwrap();
    assert_eq!(clean.exit, Some(0), "the models outlive a refused line");
}

/// A restore says when it did not happen, and never writes through a link it
/// could not remove or into a directory a run moved out of the worktree.
#[cfg(unix)]
#[test]
fn a_restore_that_cannot_happen_is_an_error() {
    let repo = student_repo("restore-error");
    let checkout = Checkout::open(repo.path()).unwrap();
    let head = checkout.stamp().unwrap().head;
    let worktree = Worktree::create(&checkout, &head).unwrap();
    let file = worktree.dir().join(HAZARD);
    let before = std::fs::read_to_string(&file).unwrap();

    let gone = worktree.edit(HAZARD, 3, Some("x")).unwrap();
    std::fs::remove_file(&file).unwrap();
    gone.restore().unwrap();
    assert_eq!(std::fs::read_to_string(&file).unwrap(), before);

    let moved = worktree.edit(HAZARD, 3, Some("x")).unwrap();
    let away = repo.path().join("away");
    std::fs::rename(file.parent().unwrap(), &away).unwrap();
    std::os::unix::fs::symlink(&away, file.parent().unwrap()).unwrap();
    assert!(moved.restore().is_err());
    let left = std::fs::read_to_string(away.join("Hazard.scala")).unwrap();
    assert!(left.contains("\nx\n"), "nothing is written outside: {left}");
}

#[test]
fn a_summary_keeps_what_fits_its_byte_bound_exactly() {
    const BYTES: usize = 4096;
    let line = |bytes: usize| format!("- {}", "x".repeat(bytes - 2));
    let later = line(BYTES - 2000 - 2);
    let both = format!("{}\n{later}\n", line(2000));
    assert_eq!(summary_of(&both).len(), BYTES, "two lines that fill it");
    let over = format!("{}\n{later}\n", line(2001));
    assert_eq!(summary_of(&over), format!("{later}\n"), "one byte over");
    let alone = line(BYTES - 1);
    assert_eq!(summary_of(&format!("{alone}\n")), format!("{alone}\n"));
    let long = format!("- before\n{}\n", line(BYTES));
    assert_eq!(
        summary_of(&long),
        "- before\n",
        "a line past the bound by itself is left out, not the lines before it"
    );

    // Only a failure or a compile error opens indented details.
    let tail = "[error] Compilation failed\n[error]   stray\n[error] Foo.scala:3:5: type mismatch\n[error]   found: Int\n";
    assert_eq!(
        summary_of(tail),
        "[error] Compilation failed\n[error] Foo.scala:3:5: type mismatch\n[error]   found: Int\n"
    );
}

#[test]
fn either_closing_line_of_a_passing_run_says_the_specs_ran() {
    let specs = ["mycpu.pipeline.CPUSpec".to_owned()];
    for tail in [
        "[info] All tests passed.\n",
        "[info] Tests: succeeded 2, failed 0\n",
    ] {
        assert!(
            matches!(outcome_of(&Ended::Exited(0), tail, &specs), Outcome::Tests { failed } if failed.is_empty()),
            "{tail}"
        );
    }
}

#[test]
fn a_trace_needs_a_record_size_and_a_first_cycle() {
    let header = json!({"first": 0, "record_bytes": 0, "fields": []});
    let trailer = json!({"records": 0, "end": {}}).to_string();
    let mut data = header.to_string().into_bytes();
    data.push(b'\n');
    data.extend(trailer.as_bytes());
    data.extend(u64::try_from(trailer.len()).unwrap().to_le_bytes());
    data.extend(b"OBSEND01");
    assert_eq!(
        read_trace(&data).unwrap_err(),
        "the header has no record size"
    );

    let mut unplaced = obs_trace(3, 3);
    let header_end = unplaced.iter().position(|&b| b == b'\n').unwrap();
    let header = String::from_utf8(unplaced[..header_end].to_vec()).unwrap();
    let without_first = header.replace("\"first\":40,", "");
    assert_ne!(header, without_first);
    unplaced.splice(..header_end, without_first.into_bytes());
    assert_eq!(
        read_trace(&unplaced).unwrap_err(),
        "the header has no first cycle",
        "a window with no first cycle would be drawn at the wrong cycles"
    );
}

/// The bootcamp clone builds read: CodeTrial's own `BOOTCAMP_DIR` when set,
/// relative to the student's checkout, else the checkout's own clone.
#[test]
fn the_bootcamp_is_the_one_named_or_the_checkouts_own() {
    let root = std::path::Path::new("/home/student/ca2026-mycpu");
    let own = root.join("externals/chisel-bootcamp");
    assert_eq!(super::attempt::bootcamp_dir(root, None), own);
    assert_eq!(
        super::attempt::bootcamp_dir(root, Some("".into())),
        own,
        "an empty one is unset"
    );
    assert_eq!(
        super::attempt::bootcamp_dir(root, Some("../bootcamp".into())),
        root.join("../bootcamp"),
        "a relative one is the checkout's"
    );
    assert_eq!(
        super::attempt::bootcamp_dir(root, Some("/opt/bootcamp".into())),
        std::path::Path::new("/opt/bootcamp")
    );
}

/// A trace whose end is missing or wrong is cut off, whatever precedes it,
/// and never read past its start.
#[test]
fn a_trace_without_its_end_is_cut_off() {
    let cut = Err("the trace was cut off: it has no trailer".to_owned());
    let whole = super::tests::trace(3, 3);
    assert!(read_trace(&whole).is_ok());
    let mut flipped = whole;
    let last = flipped.len() - 1;
    flipped[last] ^= 1;
    assert_eq!(
        read_trace(&flipped).map(|t| t.first),
        cut,
        "a wrong end marker"
    );
    // Shorter than a length and a marker: the header, then the marker alone.
    let short = [b"{}\n".as_slice(), b"OBSEND01"].concat();
    assert_eq!(read_trace(&short).map(|t| t.first), cut);
    // A trailer whose length points before the trace's start.
    let mut long = b"{}\n".to_vec();
    long.extend(u64::MAX.to_le_bytes());
    long.extend(b"OBSEND01");
    assert_eq!(read_trace(&long).map(|t| t.first), cut);

    // A whole trailer after a header that says nothing: the header is what is
    // wrong, not the end.
    let trailer = br#"{"records":0,"end":{}}"#;
    let mut small = b"{}\n".to_vec();
    small.extend(trailer);
    small.extend(u64::try_from(trailer.len()).unwrap().to_le_bytes());
    small.extend(b"OBSEND01");
    assert_ne!(read_trace(&small).map(|t| t.first), cut);
}

/// Only a source that is not there copies as nothing: a student who has built
/// no program has nothing to bring. A copy that fails says so, or every spec
/// that needs the program fails for a reason nobody is told.
#[cfg(unix)]
#[test]
fn a_tree_that_cannot_be_copied_is_an_error_and_a_missing_one_is_not() {
    use super::attempt::copy_tree;

    let scratch = student_repo("copy-tree");
    let (from, to) = (scratch.path().join("from"), scratch.path().join("to"));
    copy_tree(&from, &to).unwrap();
    assert!(!to.exists());

    std::fs::create_dir_all(from.join("rv32")).unwrap();
    std::fs::write(from.join("rv32/fib.elf"), "fib").unwrap();
    copy_tree(&from, &to).unwrap();
    assert_eq!(std::fs::read(to.join("rv32/fib.elf")).unwrap(), b"fib");

    // A directory in the program's place stops the copy for any user.
    let blocked = scratch.path().join("blocked");
    std::fs::create_dir_all(blocked.join("rv32/fib.elf")).unwrap();
    assert!(copy_tree(&from, &blocked).is_err());
}

/// A program the student built and CodeTrial could not copy leaves the list
/// with its reason, which the bug item shows.
#[cfg(unix)]
#[test]
fn a_program_that_cannot_be_copied_is_named_with_the_reason() {
    use std::os::unix::fs::PermissionsExt as _;

    let repo = student_repo("sealed-program");
    repo.write("build/sw/mycpu/rv32im_zicsr/fib.elf", "fib");
    repo.write("build/sw/mycpu/rv32im_zicsr/sealed.elf", "sealed");
    let from = repo.path().join("build/sw/mycpu/rv32im_zicsr");
    let sealed = from.join("sealed.elf");
    std::fs::set_permissions(&sealed, std::fs::Permissions::from_mode(0o000)).unwrap();

    // Root reads a file whatever its mode, so there is nothing to refuse.
    if std::fs::read(&sealed).is_ok() {
        return;
    }
    let tools = bug_tools(&repo);
    let attempt = attempt_over(&repo, Config::parse(&config()).unwrap(), tools);
    let brief = attempt.bug_brief();
    assert_eq!(brief.programs, ["fib.elf"]);
    let why = brief.build_error.expect("the missing program is explained");
    assert!(why.contains("sealed.elf"), "{why}");

    // Not a model build that failed: a student who claims nothing still earns
    // the bug item's 0 rather than a gap.
    let facts = attempt.facts();
    assert_eq!(facts["bug"]["buildError"], serde_json::Value::Null);
    assert_eq!(
        super::record::bug_mark(&facts["bug"]),
        (serde_json::json!(0), serde_json::Value::Null)
    );
}

/// Without a scratch directory nothing can be copied: every program is dropped
/// and the reason given, unless there was none to drop, which needs no word.
#[test]
fn no_scratch_directory_drops_every_program_and_says_why_only_if_any() {
    let unmade = || Err(std::io::Error::other("no room for a scratch directory"));
    let from = std::path::Path::new("unread");

    let mut none = Vec::new();
    let (scratch, why) = super::attempt::copy_programs(from, &mut none, unmade());
    assert!(scratch.is_none());
    assert_eq!(why, None);

    let mut some = vec!["fib.elf".to_string()];
    let (scratch, why) = super::attempt::copy_programs(from, &mut some, unmade());
    assert!(scratch.is_none());
    assert!(some.is_empty());
    let why = why.expect("dropped programs are explained");
    assert!(why.contains("no room for a scratch directory"), "{why}");
}
