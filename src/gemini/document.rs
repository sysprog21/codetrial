use serde_json::{Value, json};

use crate::document_reading::{Reading, UNTRUSTED_ITEMS};

use super::rest_base::google_content_url;
use super::side_calls::side_call_once;
use super::{GeminiKeys, content_request};

pub(crate) async fn read_document(
    keys: &GeminiKeys,
    model: &str,
    reading: &Reading,
) -> Result<Value, &'static str> {
    read_document_at(keys, &google_content_url(model), reading).await
}

async fn read_document_at(
    keys: &GeminiKeys,
    url: &str,
    reading: &Reading,
) -> Result<Value, &'static str> {
    let schema = reading.schema();
    let notes = format!("{UNTRUSTED_ITEMS}\n{}", reading.instructions());
    let prompt = reading.prompt();
    let generation = json!({
        "responseMimeType":"application/json",
        "responseJsonSchema":schema,
        "maxOutputTokens":4096,
        "temperature":0.0,
        "thinkingConfig":{"thinkingBudget":0}
    });
    let ask = |notes: &str| {
        let request = content_request(notes, &prompt, generation.clone());
        async move {
            side_call_once(keys, url, &request, reading.label(), "-", false)
                .await
                .map_err(|_| "gemini.transport")
        }
    };
    match reading.validate_text(&ask(&notes).await?) {
        Ok(answer) => Ok(answer),
        Err(code) => {
            eprintln!("document_reader {} Gemini refusal {code}", reading.label());
            let notes = format!(
                "{notes}\nThe previous answer was refused at {code}. Provide a complete answer following the schema."
            );
            reading.validate_text(&ask(&notes).await?)
        }
    }
}

#[cfg(test)]
#[path = "../../tests/unit/gemini/document.rs"]
mod tests;
