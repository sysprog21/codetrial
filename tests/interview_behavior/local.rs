//! The local stand-in for the interviewer: an OpenAI-compatible server named
//! by `BEHAVIOR_LOCAL_BASE`, spoken to and read back in Gemini's shapes so the
//! rest of the conversation reads one shape whoever answered.

use super::{Conversation, incidents, live_tool_declarations};
use serde_json::{Value, json};

impl Conversation {
    pub(super) async fn generate_local(&self, base: &str) -> Value {
        let tools = live_tool_declarations(
            self.state.interview_loop,
            self.state.interview_mode,
            self.state.example_drawing_enabled,
        )
        .as_array()
        .into_iter()
        .flatten()
        .map(|tool| {
            let parameters = tool
                .get("parameters")
                .map(lower_schema_types)
                .unwrap_or_else(|| json!({ "type": "object", "properties": {} }));
            json!({ "type": "function", "function": {
                "name": tool["name"],
                "description": tool["description"],
                "parameters": parameters,
            }})
        })
        .collect::<Vec<_>>();
        incidents::REQUESTS.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let chat = self
            .client
            .post(format!("{base}/v1/chat/completions"))
            .json(&json!({
                "messages": chat_messages(&self.instructions, &self.contents),
                "tools": tools,
                "temperature": 0.7,
                // No thinking pass, like the live interviewer it stands in for.
                "chat_template_kwargs": { "enable_thinking": false },
            }))
            .send()
            .await;

        // Failures in the error shape `generate` gives Gemini's, so `try_say`
        // reports either backend's the same way.
        let response = match chat {
            Ok(response) => response,
            Err(error) => {
                return json!({ "error": { "code": "transport", "message": error.to_string() } });
            }
        };
        let code = response.status().as_u16();
        if code >= 400 {
            return json!({ "error": { "code": code } });
        }
        match response.json::<Value>().await {
            Ok(chat) => gemini_shaped(&chat),
            Err(_) => json!({ "error": { "code": "unreadable" } }),
        }
    }
}

/// Gemini's schema types are upper-case enum names; JSON Schema's are lower.
fn lower_schema_types(node: &Value) -> Value {
    match node {
        Value::Object(map) => Value::Object(
            map.iter()
                .map(|(key, value)| {
                    let value = match (key.as_str(), value) {
                        ("type", Value::String(name)) => Value::String(name.to_lowercase()),
                        _ => lower_schema_types(value),
                    };
                    (key.clone(), value)
                })
                .collect(),
        ),
        Value::Array(items) => Value::Array(items.iter().map(lower_schema_types).collect()),
        other => other.clone(),
    }
}

/// Gemini's contents as OpenAI chat messages. Gemini pairs a function call
/// with its response by position, OpenAI by id, so ids are minted for the
/// calls and handed to the responses in the same order.
fn chat_messages(instructions: &str, contents: &[Value]) -> Vec<Value> {
    let mut messages = vec![json!({ "role": "system", "content": instructions })];
    let mut pending = std::collections::VecDeque::new();
    for (turn, content) in contents.iter().enumerate() {
        let parts = content["parts"].as_array().cloned().unwrap_or_default();
        let text = parts
            .iter()
            .filter_map(|part| part["text"].as_str())
            .collect::<String>();
        if content["role"] == "model" {
            let calls = parts
                .iter()
                .filter_map(|part| part.get("functionCall"))
                .enumerate()
                .map(|(index, call)| {
                    let id = format!("call-{turn}-{index}");
                    pending.push_back(id.clone());
                    json!({ "id": id, "type": "function", "function": {
                        "name": call["name"],
                        "arguments": call.get("args").cloned().unwrap_or_else(|| json!({})).to_string(),
                    }})
                })
                .collect::<Vec<_>>();
            let mut message = json!({ "role": "assistant", "content": text });
            if !calls.is_empty() {
                message["tool_calls"] = Value::Array(calls);
            }
            messages.push(message);
            continue;
        }
        for part in &parts {
            if let Some(answer) = part.get("functionResponse") {
                messages.push(json!({
                    "role": "tool",
                    "tool_call_id": pending.pop_front().unwrap_or_default(),
                    "content": answer["response"].to_string(),
                }));
            }
        }
        if !text.is_empty() {
            messages.push(json!({ "role": "user", "content": text }));
        }
    }
    messages
}

/// An OpenAI chat response in the shape `generateContent` answers with, so
/// the rest of the conversation reads one shape whoever answered. A response
/// with neither text nor a tool call is shaped as an empty reply carrying how
/// it ended; `Turn::unanswered` judges whether that silence was owed words.
fn gemini_shaped(chat: &Value) -> Value {
    let message = &chat["choices"][0]["message"];

    // An answer with no message at all (no choices, or an error object) is
    // unreadable rather than silence, which no fixed-script check would fail.
    if !message.is_object() {
        return json!({ "error": { "code": "unreadable" } });
    }
    let mut parts = Vec::new();
    if let Some(text) = message["content"].as_str().filter(|text| !text.is_empty()) {
        parts.push(json!({ "text": text }));
    }
    for call in message["tool_calls"].as_array().into_iter().flatten() {
        let args = call["function"]["arguments"]
            .as_str()
            .and_then(|args| serde_json::from_str::<Value>(args).ok())
            .unwrap_or_else(|| json!({}));
        parts.push(json!({ "functionCall": { "name": call["function"]["name"], "args": args } }));
    }

    // The finish reason goes along in Gemini's names, so a reply cut off reads
    // as one and an empty reply says how it stopped. An explicit refusal is a
    // stop, never silence.
    let finish = if message["refusal"]
        .as_str()
        .is_some_and(|refusal| !refusal.is_empty())
    {
        Some("REFUSAL".to_string())
    } else {
        chat["choices"][0]["finish_reason"]
            .as_str()
            .map(|finish| match finish {
                // Text Generation Inference ends a finished reply on its end
                // token or a stop sequence; both are Gemini's STOP.
                "eos_token" | "stop_sequence" => "STOP".to_string(),
                "length" => "MAX_TOKENS".to_string(),
                "content_filter" => "SAFETY".to_string(),
                other => other.to_uppercase(),
            })
    };
    json!({ "candidates": [{
        "content": { "role": "model", "parts": parts },
        "finishReason": finish,
    }] })
}

#[test]
fn a_local_answer_keeps_how_it_ended_in_gemini_spelling() {
    let finish = |chat: Value| gemini_shaped(&chat)["candidates"][0]["finishReason"].clone();
    let choice = |message: Value, finish: &str| json!({ "choices": [{ "message": message, "finish_reason": finish }] });
    assert_eq!(finish(choice(json!({ "content": "Hi." }), "stop")), "STOP");
    for finished in ["eos_token", "stop_sequence"] {
        assert_eq!(finish(choice(json!({ "content": "" }), finished)), "STOP");
    }
    let unrefused = json!({ "content": "Hi.", "refusal": "" });
    assert_eq!(finish(choice(unrefused, "stop")), "STOP");
    assert_eq!(
        finish(choice(json!({ "content": "" }), "length")),
        "MAX_TOKENS"
    );
    assert_eq!(
        finish(choice(json!({ "content": "" }), "content_filter")),
        "SAFETY"
    );
    let refused = json!({ "content": null, "refusal": "I cannot help." });
    assert_eq!(finish(choice(refused, "stop")), "REFUSAL");
    let malformed = |chat: Value| gemini_shaped(&chat)["error"]["code"].clone();
    assert_eq!(malformed(json!({})), "unreadable");
    assert_eq!(malformed(json!({ "choices": [] })), "unreadable");
    let messageless = json!({ "choices": [{ "finish_reason": "stop" }] });
    assert_eq!(malformed(messageless), "unreadable");
    assert_eq!(finish(choice(json!({ "content": "" }), "stop")), "STOP");
    let shaped = gemini_shaped(&choice(json!({ "content": "Hi." }), "stop"));
    assert_eq!(
        shaped["candidates"][0]["content"]["parts"][0]["text"],
        "Hi."
    );
}
