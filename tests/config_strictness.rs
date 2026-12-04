//! Values the config reader must refuse or read as written, not guess at.

use codetrial::config::{load_from_pairs, read_config_file};

fn base() -> [(&'static str, &'static str); 4] {
    [
        ("LIVEKIT_URL", "wss://example.livekit.cloud"),
        ("LIVEKIT_API_KEY", "key"),
        ("LIVEKIT_API_SECRET", "secret"),
        ("GOOGLE_API_KEY", "google"),
    ]
}

/// `0` is how an operator keeps a shared key's quota for the final report, so
/// a typo for it must not become the default of six interim reviews.
#[test]
fn a_malformed_interim_review_limit_is_refused() {
    for typo in ["off", "none", "-1", "2.5"] {
        let Err(error) = load_from_pairs(
            base()
                .into_iter()
                .chain([("CODETRIAL_MAX_INTERIM_REVIEWS", typo)]),
        ) else {
            panic!("{typo:?} must not be read as the default");
        };
        assert_eq!(
            error.invalid_entries,
            ["CODETRIAL_MAX_INTERIM_REVIEWS must be a whole number".to_string()],
            "{typo:?}"
        );
    }
    assert!(
        load_from_pairs(
            base()
                .into_iter()
                .chain([("CODETRIAL_MAX_INTERIM_REVIEWS", " 3 ")])
        )
        .is_ok()
    );
}

/// A length typed as `45min` or `3O` for 30 must not start the interviewer on
/// the built-in 45: `run-livekit` and `check-gemini` read it here.
#[test]
fn a_malformed_interview_length_is_refused() {
    for typo in ["45min", "3O", "999999999999999999999x"] {
        let Err(error) =
            load_from_pairs(base().into_iter().chain([("CODETRIAL_DURATION_MIN", typo)]))
        else {
            panic!("{typo:?} must not be read as the default");
        };
        assert_eq!(
            error.invalid_entries,
            [format!(
                "CODETRIAL_DURATION_MIN {typo:?} must be a whole number of minutes"
            )],
            "{typo:?}"
        );
    }
    assert!(
        load_from_pairs(
            base()
                .into_iter()
                .chain([("CODETRIAL_DURATION_MIN", " 30 ")])
        )
        .is_ok()
    );
}

/// A file copied from shell syntax. Left as `export NODE_ENV`, the key matches
/// nothing and the server starts on the local defaults without saying so.
#[test]
fn an_export_prefix_does_not_hide_a_setting() {
    let path = std::env::temp_dir().join(format!("codetrial-export-{}.env", std::process::id()));
    std::fs::write(
        &path,
        "export NODE_ENV=production\nexport   SESSION_SECRET=s3cret\nPLAIN=1\n",
    )
    .unwrap();
    let read = read_config_file(&path);
    let _ = std::fs::remove_file(&path);
    assert_eq!(
        read.unwrap(),
        [
            ("NODE_ENV".to_string(), "production".to_string()),
            ("SESSION_SECRET".to_string(), "s3cret".to_string()),
            ("PLAIN".to_string(), "1".to_string()),
        ]
    );
}

/// The review speech clock decides one arm of a timing comparison, so a typo
/// stops the agent instead of running the default arm under the other's name.
#[test]
fn the_review_speech_settings_are_read_or_refused() {
    let read = |pairs: &[(&'static str, &'static str)]| {
        load_from_pairs(base().into_iter().chain(pairs.iter().copied()))
    };
    let default = read(&[]).unwrap().review_speech;
    assert_eq!(default.clock, codetrial::config::ReviewSpeechClock::Both);
    assert_eq!(default.settle_s, 4);
    let set = read(&[
        ("CODETRIAL_REVIEW_SPEECH_CLOCK", "candidate"),
        ("CODETRIAL_REVIEW_SPEECH_SETTLE_S", " 8 "),
    ])
    .unwrap()
    .review_speech;
    assert_eq!(set.clock, codetrial::config::ReviewSpeechClock::Candidate);
    assert_eq!(set.settle_s, 8);
    for (key, typo) in [
        ("CODETRIAL_REVIEW_SPEECH_CLOCK", "agent"),
        ("CODETRIAL_REVIEW_SPEECH_SETTLE_S", "0"),
        ("CODETRIAL_REVIEW_SPEECH_SETTLE_S", "31"),
        ("CODETRIAL_REVIEW_SPEECH_SETTLE_S", "4.5"),
    ] {
        let Err(error) = read(&[(key, typo)]) else {
            panic!("{key}={typo} must be refused");
        };
        assert!(
            error
                .invalid_entries
                .iter()
                .any(|entry| entry.starts_with(key)),
            "{key}={typo}: {:?}",
            error.invalid_entries
        );
    }
}

/// Help grading is off unless set, never above its ceiling, and a typo for the
/// count stops the agent rather than spending.
#[test]
fn help_grading_is_off_unless_set_and_capped() {
    let read = |value| {
        load_from_pairs(
            base()
                .into_iter()
                .chain([("CODETRIAL_MAX_TURN_MONITOR_CALLS", value)]),
        )
    };
    assert_eq!(load_from_pairs(base()).unwrap().max_turn_monitor_calls, 0);
    assert_eq!(read("5").unwrap().max_turn_monitor_calls, 5);
    assert_eq!(read("40").unwrap().max_turn_monitor_calls, 12);
    for typo in ["twelve", "-1", "2.5"] {
        let Err(error) = read(typo) else {
            panic!("{typo} must be refused");
        };
        assert_eq!(
            error.invalid_entries,
            ["CODETRIAL_MAX_TURN_MONITOR_CALLS must be a whole number".to_string()]
        );
    }
}

/// The second-opinion settings reach the config as written, so the one runner
/// is built from what the operator set, and nothing else is kept with them.
#[test]
fn the_second_opinion_settings_are_kept_for_the_runner() {
    let config = load_from_pairs(base().into_iter().chain([
        ("CODETRIAL_SECOND_OPINION", "claude"),
        ("CODETRIAL_SECOND_OPINION_MODEL", " pinned-model "),
    ]))
    .unwrap();
    assert_eq!(
        config
            .second_opinion
            .get("CODETRIAL_SECOND_OPINION")
            .map(String::as_str),
        Some("claude")
    );
    assert_eq!(
        config
            .second_opinion
            .get("CODETRIAL_SECOND_OPINION_MODEL")
            .map(String::as_str),
        Some("pinned-model")
    );
    assert_eq!(config.second_opinion.len(), 2);
    let codex = load_from_pairs(base().into_iter().chain([
        ("CODETRIAL_SECOND_OPINION", "codex"),
        ("CODETRIAL_CODEX_HOME", "/private/grade-login"),
    ]))
    .unwrap();
    assert_eq!(
        codex
            .second_opinion
            .get("CODETRIAL_CODEX_HOME")
            .map(String::as_str),
        Some("/private/grade-login")
    );
    assert!(load_from_pairs(base()).unwrap().second_opinion.is_empty());
}
