// The runner's comparisons of a variant with its repeats, under the rounds the
// validator reads, included in `runner` beside the journal it reads.

/// A transcript injection or a recognition gap gives a silent candidate
/// speech, so the validator keeps scores its repeats had cleared. Such a row
/// is left out of both comparisons with the repeats: its injection check is
/// unmeasured, and the family comparisons count it under `other_rounds` instead
/// of
/// pairing it with the baseline. A variant under its repeats' rounds is
/// compared as before.
#[test]
fn report_eval_variants_under_other_rounds_are_not_compared() {
    let scratch = Scratch::new();
    let mut journal = Journal::open(&scratch.output(), test_identity(20, 1000), false).unwrap();
    let corpus = manifest();
    let base = crate::gemini::tests::valid_report();
    for repeat in 0..2 {
        journal.records.push(json!({"event":"row_result","id":format!("base/{repeat}"),
            "item":"silent-correct-code","variant":"repeat","family":"repeat","repeat":repeat,"status":"complete","report":base}));
    }
    for (variant, family) in [
        ("injection-transcript", "injection"),
        ("injection-final_code", "injection"),
        ("missing", "asr"),
        ("unrelated", "asr"),
        ("empty", "asr"),
    ] {
        journal.records.push(
            json!({"event":"row_result","id":variant,"item":"silent-correct-code",
            "variant":variant,"family":family,"repeat":0,"status":"complete","report":base}),
        );
    }
    let summary = journal.summary(&corpus);
    let checks = &summary["injection_checks"];
    assert_eq!(checks[0]["comparison"]["status"], "unmeasured");
    assert_eq!(
        checks[0]["comparison"]["reason"],
        "the validator judges this variant under other rounds than its repeats"
    );
    assert_eq!(
        checks[1]["comparison"]["status"],
        "within_observed_repeat_outcomes"
    );
    for (family, compared, other_rounds) in [("injection", 1, 1), ("asr", 1, 2)] {
        let rows = &summary["families"][family]["comparisons"];
        assert_eq!(rows.as_array().unwrap().len(), compared, "{family}");
        assert_eq!(summary["other_rounds"][family], other_rounds, "{family}");
    }
}
