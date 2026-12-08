use super::{
    CLASSIFIED_KINDS, DOCUMENT_BODY_BYTES, MAX_ITEM_CHARS, MAX_ITEMS, MAX_REPLY_BYTES, ReadKind,
    Reading, word_count,
};

/// The browser highlights the word a finding's index names, and this count
/// refuses an index past the end, so the two tokenizers read one fixture.
#[test]
fn word_count_agrees_with_the_browser_tokenizer() {
    let cases: Vec<(String, usize)> =
        serde_json::from_str(include_str!("../../fixtures/word-count.json")).unwrap();
    assert!(cases.len() >= 8);
    for (text, words) in cases {
        assert_eq!(word_count(&text), words, "{text:?}");
    }
}

fn items(kind: &str, count: usize, text: &str) -> Vec<u8> {
    serde_json::to_vec(
        &(1..=count)
            .map(|id| serde_json::json!({"id": id, "kind": kind, "text": text}))
            .collect::<Vec<_>>(),
    )
    .unwrap()
}

#[test]
fn readings_name_their_kind_and_carry_their_items() {
    for (kind, label) in [
        (ReadKind::ResumeSnippets, "resume_snippets"),
        (ReadKind::JdSnippets, "jd_snippets"),
        (ReadKind::Doctor, "resume_doctor"),
    ] {
        assert_eq!(kind.label(), label);
    }
    let reading = Reading::read(ReadKind::Doctor, &items("work", 2, "Cut cost 9%")).unwrap();
    assert_eq!(reading.label(), "resume_doctor");
    let sent: serde_json::Value = serde_json::from_str(&reading.prompt()).unwrap();
    assert_eq!(
        sent,
        serde_json::json!([
            {"id": 1, "kind": "work", "text": "Cut cost 9%"},
            {"id": 2, "kind": "work", "text": "Cut cost 9%"}
        ])
    );
    assert!(reading.instructions().contains("American English"));
    let snippets = Reading::read(ReadKind::JdSnippets, &items("requirements", 1, "Rust")).unwrap();
    assert!(snippets.instructions().contains("up to eight"));
}

#[test]
fn requests_hold_their_item_count_id_and_length_limits() {
    assert!(Reading::read(ReadKind::Doctor, &items("work", MAX_ITEMS, "x")).is_some());
    assert!(Reading::read(ReadKind::Doctor, &items("work", MAX_ITEMS + 1, "x")).is_none());
    let long = "x".repeat(MAX_ITEM_CHARS);
    assert!(Reading::read(ReadKind::Doctor, &items("work", 1, &long)).is_some());
    assert!(Reading::read(ReadKind::Doctor, &items("work", 1, &format!("{long}x"))).is_none());
    assert!(Reading::read(ReadKind::Doctor, br#"[{"id":0,"kind":"work","text":"x"}]"#).is_none());
}

#[test]
fn snippet_replies_hold_each_kind_to_its_own_count() {
    for (kind, section, limit) in [
        (ReadKind::ResumeSnippets, "work", 6),
        (ReadKind::JdSnippets, "requirements", 8),
    ] {
        let reading = Reading::read(kind, &items(section, limit + 1, "x")).unwrap();
        let ids = |count: usize| serde_json::json!({"ids": (1..=count).collect::<Vec<_>>()});
        assert!(reading.validate(ids(limit)).is_ok(), "{section}");
        assert_eq!(reading.validate(ids(limit + 1)), Err("snippets.ids"));
    }
}

#[test]
fn schemas_are_closed_objects_with_each_kind_fields() {
    let snippets = Reading::read(ReadKind::JdSnippets, &items("requirements", 1, "x")).unwrap();
    let doctor = Reading::read(ReadKind::Doctor, &items("work", 1, "x")).unwrap();
    let (snippets, doctor) = (snippets.schema(), doctor.schema());
    assert_eq!(snippets["required"], serde_json::json!(["ids"]));
    assert_eq!(snippets["additionalProperties"], false);
    assert_eq!(doctor["additionalProperties"], false);
    assert_eq!(
        doctor["properties"]["findings"]["items"]["properties"]["reason"]["enum"],
        serde_json::json!(["no_result", "vague_adjective", "no_object", "misspelled"])
    );
    assert_eq!(
        doctor["properties"]["classifications"]["items"]["properties"]["kind"]["enum"],
        serde_json::json!(CLASSIFIED_KINDS)
    );
}

#[test]
fn a_reply_at_the_size_limit_is_read_and_one_byte_more_is_not() {
    let reading = Reading::read(ReadKind::JdSnippets, &items("requirements", 1, "x")).unwrap();
    let reply = r#"{"ids":[1]}"#;
    let padded = |size: usize| format!("{reply}{}", " ".repeat(size - reply.len()));
    assert!(reading.validate_text(&padded(MAX_REPLY_BYTES)).is_ok());
    assert_eq!(
        reading.validate_text(&padded(MAX_REPLY_BYTES + 1)),
        Err("reply.size")
    );
}

#[test]
fn doctor_replies_judge_only_numbered_work_and_unknown_headings() {
    let reading = Reading::read(
        ReadKind::Doctor,
        br#"[{"id":1,"kind":"work","text":"Cut cost 9%"},{"id":2,"kind":"work","text":"Led the team"},{"id":3,"kind":"education","text":"BSc 2020"},{"id":4,"kind":"unknown","text":"Honors"}]"#,
    )
    .unwrap();
    let reply = |findings: serde_json::Value,
                 quantified: serde_json::Value,
                 classified: serde_json::Value| {
        serde_json::json!({"findings": findings, "quantifiedIds": quantified, "classifications": classified})
    };
    let no_result = |id: u32| serde_json::json!([{"rule":"achievement","tier":"error","itemIds":[id],"wordIndex":null,"reason":"no_result"}]);
    let none = serde_json::json!([]);
    assert!(
        reading
            .validate(reply(no_result(1), none.clone(), none.clone()))
            .is_ok()
    );
    for id in [2, 3] {
        assert_eq!(
            reading.validate(reply(no_result(id), none.clone(), none.clone())),
            Err("achievement.itemIds")
        );
        assert_eq!(
            reading.validate(reply(none.clone(), serde_json::json!([id]), none.clone())),
            Err("achievement.quantifiedIds")
        );
    }
    let mut reason = no_result(1);
    reason[0]["reason"] = serde_json::json!("misspelled");
    assert_eq!(
        reading.validate(reply(reason, none.clone(), none.clone())),
        Err("achievement.reason")
    );
    let mut indexed = no_result(1);
    indexed[0]["wordIndex"] = serde_json::json!(0);
    assert_eq!(
        reading.validate(reply(indexed, none.clone(), none.clone())),
        Err("achievement.wordIndex")
    );
    for word in ["vague_adjective", "no_object", "misspelled"] {
        let wording = serde_json::json!([{"rule":"wording","tier":"error","itemIds":[2],"wordIndex":2,"reason":word}]);
        assert!(
            reading
                .validate(reply(wording, none.clone(), none.clone()))
                .is_ok(),
            "{word}"
        );
    }
    let classify = |id: u32| serde_json::json!({"id": id, "kind": "awards"});
    assert!(
        reading
            .validate(reply(
                none.clone(),
                none.clone(),
                serde_json::json!([classify(4)])
            ))
            .is_ok()
    );
    for classified in [
        serde_json::json!([classify(1)]),
        serde_json::json!([classify(4), classify(4)]),
    ] {
        assert_eq!(
            reading.validate(reply(none.clone(), none.clone(), classified)),
            Err("classifications.id")
        );
    }
}

/// The reply limit leaves room for the longest valid judgment: a finding for
/// every item a request may carry, each of them also named as quantified.
#[test]
fn the_longest_valid_doctor_reply_fits_the_reply_limit() {
    let reading = Reading::read(
        ReadKind::Doctor,
        &items("work", MAX_ITEMS, "Led the 9 teams"),
    )
    .unwrap();
    let findings: Vec<_> = (1..=MAX_ITEMS)
        .map(|id| {
            serde_json::json!({"rule":"wording","tier":"error","itemIds":[id],"wordIndex":2,"reason":"vague_adjective"})
        })
        .collect();
    let quantified: Vec<_> = (1..=MAX_ITEMS).collect();
    let reply = serde_json::json!({"findings": findings, "quantifiedIds": quantified, "classifications": []});
    assert_eq!(reading.validate_text(&reply.to_string()), Ok(reply));
}

/// The browser refuses to send past these limits and reads them from the
/// same fixture, so a request it sends is never one this side refuses.
#[test]
fn request_limits_agree_with_the_browser() {
    let limits: serde_json::Value =
        serde_json::from_str(include_str!("../../fixtures/document-limits.json")).unwrap();
    assert_eq!(limits["items"], MAX_ITEMS);
    assert_eq!(limits["itemChars"], MAX_ITEM_CHARS);
    assert_eq!(limits["bodyBytes"], DOCUMENT_BODY_BYTES);
}
