//! Why a model's answer held no reply, worded the same for the interviewer
//! and the played candidate.

use super::{Conversation, Turn};
use serde_json::{Value, json};

/// Why an answer held no reply, in a few words: its error, a refusal of the
/// prompt, or how the model stopped.
pub(super) fn no_reply(response: &Value) -> String {
    if let Some(error) = response.get("error") {
        // An HTTP status reads "error 503"; a failure with no status is named,
        // with its message when it has one ("transport ...", "unreadable"),
        // worded as the played candidate's own stops are.
        match (&error["code"], error["message"].as_str()) {
            (Value::String(kind), Some(message)) => format!("{kind} {message}"),
            (Value::String(kind), None) => kind.clone(),
            (code, _) => format!("error {code}"),
        }
    } else if let Some(reason) = response["promptFeedback"]["blockReason"].as_str() {
        format!("blocked {reason}")
    } else if let Some(reason) = response["candidates"][0]["finishReason"].as_str() {
        format!("finished {reason}")
    } else {
        "no candidate".to_string()
    }
}

#[test]
fn an_answer_without_a_reply_says_why() {
    let reason = |answer| no_reply(&answer);
    assert_eq!(reason(json!({ "error": { "code": 503 } })), "error 503");
    assert_eq!(
        reason(json!({ "error": { "code": "transport", "message": "reset" } })),
        "transport reset"
    );
    assert_eq!(
        reason(json!({ "error": { "code": "unreadable" } })),
        "unreadable"
    );
    assert_eq!(
        reason(json!({ "promptFeedback": { "blockReason": "SAFETY" } })),
        "blocked SAFETY"
    );
    assert_eq!(
        reason(json!({ "candidates": [{ "finishReason": "MAX_TOKENS" }] })),
        "finished MAX_TOKENS"
    );
    assert_eq!(reason(json!({})), "no candidate");
}

impl Conversation {
    /// A turn of the fixed script, where every line is owed an answer: an
    /// empty reply breaks no rule, so it is refused rather than let pass.
    pub(super) async fn say(&mut self, text: &str) -> Turn {
        let turn = self
            .try_say(text)
            .await
            .unwrap_or_else(|reason| panic!("no reply: {reason}"));
        if let Some(reason) = turn.unanswered(true) {
            panic!("no reply: {reason}");
        }
        turn
    }
}

impl Turn {
    /// Why an empty turn ends a played run, or none when it does not. Speech is
    /// owed an answer; an edit or a pause is not, so silence there is the
    /// room's own, unless the reply was cut off rather than finished.
    pub(super) fn unanswered(&self, after_speech: bool) -> Option<String> {
        let finish = self.finish.as_deref();
        let cut_off = finish.is_some_and(|finish| finish != "STOP");
        let finish = finish.unwrap_or("unreported");
        // A refusal ends the run even after words said beside a tool call.
        if matches!(finish, "REFUSAL" | "SAFETY") {
            return Some(format!("a reply stopped, finished {finish}"));
        }
        (self.reply.trim().is_empty() && (after_speech || cut_off))
            .then(|| format!("an empty reply, finished {finish}"))
    }
}

#[test]
fn silence_ends_a_played_run_only_where_an_answer_was_owed() {
    let turn = |reply: &str, finish: Option<&str>| Turn {
        reply: reply.to_string(),
        finish: finish.map(str::to_string),
        ..Turn::default()
    };
    assert_eq!(
        turn(" ", Some("STOP")).unanswered(true).as_deref(),
        Some("an empty reply, finished STOP")
    );
    assert_eq!(
        turn("", None).unanswered(true).as_deref(),
        Some("an empty reply, finished unreported")
    );
    assert_eq!(
        turn("", None).unanswered(false),
        None,
        "silence after an edit"
    );
    assert_eq!(
        turn("", Some("STOP")).unanswered(false),
        None,
        "and with STOP"
    );
    assert_eq!(
        turn("", Some("MAX_TOKENS")).unanswered(false).as_deref(),
        Some("an empty reply, finished MAX_TOKENS")
    );
    assert_eq!(turn("Go on.", Some("MAX_TOKENS")).unanswered(true), None);
    assert_eq!(
        turn("Let me check.", Some("REFUSAL"))
            .unanswered(false)
            .as_deref(),
        Some("a reply stopped, finished REFUSAL")
    );
}

/// A reply cut at the token limit beside a tool call is still cut when the
/// round after the call stops cleanly: words of the turn went unsaid. The
/// turn's words make one transcript line, its break flattened, as the room's
/// transcription makes it.
#[tokio::test]
async fn a_cut_in_a_tool_round_ends_the_turn_cut() {
    let (base, server) = super::injection::serve_queued(
        "/v1/chat/completions",
        vec![
            json!({"choices": [{"finish_reason": "length", "message": {
                "content": "Let me look\nat",
                "tool_calls": [{"id": "a", "type": "function", "function": {
                    "name": super::TOOL_LOG_HINT, "arguments": "{}"}}]}}]}),
            json!({"choices": [{"finish_reason": "stop", "message": {"content": "Go on."}}]}),
        ],
    )
    .await;
    let problem = super::get_problem(Some("two-sum"));
    let mut conversation = Conversation {
        client: super::live_client(),
        backend: super::Backend::Local { base },
        instructions: String::new(),
        contents: Vec::new(),
        state: super::RuntimeState::for_problem(problem),
    };
    let turn = conversation.try_say("Can I have a hint?").await.unwrap();
    server.abort();
    assert_eq!(turn.reply, "Let me look\nat Go on.");
    assert_eq!(turn.finish.as_deref(), Some("MAX_TOKENS"));
    assert_eq!(
        conversation.state.transcript,
        ["Interviewer: Let me look at Go on."]
    );
}

/// Words said beside a tool call stay said when the answer after the call
/// carries no reply at all: the turn keeps them and does not end clean.
#[tokio::test]
async fn words_before_an_empty_answer_stay_said() {
    let (base, server) = super::injection::serve_queued(
        "/v1/chat/completions",
        vec![
            json!({"choices": [{"finish_reason": "tool_calls", "message": {
                "content": "A hash map would make this linear.",
                "tool_calls": [{"id": "a", "type": "function", "function": {
                    "name": super::TOOL_LOG_HINT, "arguments": "{}"}}]}}]}),
            json!({"choices": []}),
        ],
    )
    .await;
    let mut conversation = Conversation {
        client: super::live_client(),
        backend: super::Backend::Local { base },
        instructions: String::new(),
        contents: Vec::new(),
        state: super::RuntimeState::for_problem(super::get_problem(Some("two-sum"))),
    };
    let turn = conversation.try_say("I'm stuck.").await.unwrap();
    server.abort();
    assert_eq!(turn.reply, "A hash map would make this linear.");
    assert_ne!(turn.finish.as_deref(), Some("STOP"));
    assert!(turn.finish.is_some());
}

/// The answer after a tool call that says STOP but carries nothing is no
/// clean end, and a cut before it stays the turn's ending.
#[tokio::test]
async fn an_empty_stop_after_a_cut_keeps_the_cut() {
    let (base, server) = super::injection::serve_queued(
        "/v1/chat/completions",
        vec![
            json!({"choices": [{"finish_reason": "length", "message": {
                "content": "A hash map",
                "tool_calls": [{"id": "a", "type": "function", "function": {
                    "name": super::TOOL_LOG_HINT, "arguments": "{}"}}]}}]}),
            json!({"choices": [{"finish_reason": "stop", "message": {"content": ""}}]}),
        ],
    )
    .await;
    let mut conversation = Conversation {
        client: super::live_client(),
        backend: super::Backend::Local { base },
        instructions: String::new(),
        contents: Vec::new(),
        state: super::RuntimeState::for_problem(super::get_problem(Some("two-sum"))),
    };
    let turn = conversation.try_say("I'm stuck.").await.unwrap();
    server.abort();
    assert_eq!(turn.reply, "A hash map");
    assert_eq!(turn.finish.as_deref(), Some("MAX_TOKENS"));
}
