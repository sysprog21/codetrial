use super::read_document_at;
use crate::document_reading::{ReadKind, Reading};
use crate::gemini::GeminiKeys;
use serde_json::{Value, json};
use std::collections::VecDeque;
use std::sync::{Arc, Mutex};
use tokio::net::TcpListener;

fn doctor() -> Reading {
    Reading::read(ReadKind::Doctor, br#"[{"id":1,"kind":"work","text":"Raised throughput 20 percent"},{"id":2,"kind":"unknown","text":"Recognition"}]"#).unwrap()
}

fn judgement() -> Value {
    json!({"findings":[{"rule":"wording","tier":"error","itemIds":[1],"wordIndex":1,"reason":"no_object"}],"classifications":[{"id":2,"kind":"awards"}],"quantifiedIds":[1]})
}

#[test]
fn replies_only_reference_supplied_ids_and_bounded_words() {
    let reading = doctor();
    assert_eq!(reading.validate(judgement()), Ok(judgement()));
    for (field, rejected, code) in [
        ("reason", json!("PROVIDER_MARKER"), "wording.reason"),
        ("wordIndex", json!(5), "wording.wordIndex"),
        ("itemIds", json!([99]), "findings.itemIds"),
        ("itemIds", json!([2]), "findings.itemIds"),
        ("tier", json!("suggestion"), "findings.tier"),
        ("UNTRUSTED_KEY_MARKER", json!(true), "findings.fields"),
    ] {
        let mut value = judgement();
        value["findings"][0][field] = rejected;
        assert_eq!(reading.validate(value), Err(code));
    }
    assert_eq!(reading.validate_text("{"), Err("reply.json"));
    assert_eq!(
        reading.validate_text(r#"{"findings":[],"findings":[],"classifications":[]}"#),
        Err("reply.json"),
    );
    assert_eq!(
        reading.validate_text(
            r#"{"findings":[{"rule":"wording","rule":"wording"}],"classifications":[]}"#
        ),
        Err("reply.json"),
    );
    let mut duplicate = judgement();
    duplicate["findings"][0] = json!({"rule":"achievement","tier":"error","itemIds":[1],"wordIndex":null,"reason":"no_result"});
    assert_eq!(reading.validate(duplicate), Err("achievement.itemIds"));
    let mut value = judgement();
    value["classifications"][0]["kind"] = json!("unlisted");
    assert_eq!(reading.validate(value), Err("classifications.kind"));
}

#[test]
fn requests_do_not_mix_snippet_kinds_or_repeat_item_ids() {
    let resume = br#"[{"id":1,"kind":"work","text":"Measured the result"}]"#;
    let reader = Reading::read(ReadKind::ResumeSnippets, resume).unwrap();
    assert!(Reading::read(ReadKind::JdSnippets, resume).is_none());
    assert!(
        Reading::read(
            ReadKind::ResumeSnippets,
            br#"[{"id":1,"id":2,"kind":"work","text":"Measured the result"}]"#
        )
        .is_none()
    );
    assert!(
        Reading::read(
            ReadKind::Doctor,
            br#"[{"id":1,"kind":"skills","text":"Rust"}]"#
        )
        .is_none()
    );
    assert!(
        Reading::read(
            ReadKind::ResumeSnippets,
            br#"[{"id":1,"kind":"work","text":"One"},{"id":1,"kind":"work","text":"Two"}]"#
        )
        .is_none()
    );
    assert_eq!(reader.validate(json!({"ids":[1]})), Ok(json!({"ids":[1]})));
    assert_eq!(reader.validate(json!({"ids":[1,1]})), Err("snippets.ids"));
    assert_eq!(
        reader.validate(json!({"ids":[1],"extra":true})),
        Err("snippets.fields")
    );
}

#[tokio::test]
async fn gemini_repairs_with_a_fixed_code_and_never_echoes_provider_text() {
    let mut refused = judgement();
    refused["findings"][0]["UNTRUSTED_KEY_MARKER"] = json!("PROVIDER_VALUE_MARKER");
    let planned = Arc::new(Mutex::new(VecDeque::from([
        refused.to_string(),
        judgement().to_string(),
    ])));
    let requests = Arc::new(Mutex::new(Vec::new()));
    let captured = Arc::clone(&requests);
    let app = axum::Router::new().route(
        "/",
        axum::routing::post(move |axum::Json(request): axum::Json<Value>| {
            let planned = Arc::clone(&planned);
            let captured = Arc::clone(&captured);
            async move {
                captured.lock().unwrap().push(request);
                let answer = planned.lock().unwrap().pop_front().unwrap();
                axum::Json(json!({"candidates":[{"content":{"parts":[{"text":answer}]}}]}))
            }
        }),
    );
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}/", listener.local_addr().unwrap());
    let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let result = read_document_at(&GeminiKeys::single("fixture-key"), &url, &doctor()).await;
    server.abort();
    assert_eq!(result, Ok(judgement()));
    let requests = requests.lock().unwrap();
    assert_eq!(requests.len(), 2);
    for request in requests.iter() {
        assert!(!request.to_string().contains("UNTRUSTED_KEY_MARKER"));
        assert!(!request.to_string().contains("PROVIDER_VALUE_MARKER"));
        assert_eq!(
            request["contents"][0]["parts"][0]["text"],
            doctor().prompt()
        );
    }
    assert!(
        requests[1]["systemInstruction"]["parts"][0]["text"]
            .as_str()
            .unwrap()
            .contains("findings.fields")
    );
}
