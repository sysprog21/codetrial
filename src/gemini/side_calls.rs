//! The side calls made over HTTP rather than the live socket: the interim
//! review, the phase judgment and the key-moment notes, and the one attempt
//! on the report keys they and the peer observer share.

// This module reads the hub's imports and types through `use super::*`.
#[cfg_attr(
    not(test),
    expect(
        clippy::wildcard_imports,
        reason = "the module reads its hub through super::*"
    )
)]
use super::*;

/// The pause-time note-taker. One attempt, no repair loop, no retry.
///
/// Everything `generate_report_with_keys` spends its budget defending is
/// absent here on purpose. There is no schema to violate, because the answer
/// is lines of prose; there is nobody waiting on it, because the interview is
/// still running; and there is nothing lost when it fails, because the
/// transcript this was reading still reaches the final reviewer whole. A retry
/// would only take a second pause to re-read a stretch the next call sees
/// anyway.
pub(crate) async fn generate_interim_review_with_keys(
    keys: &GeminiKeys,
    model: &str,
    prompt: &str,
    scope: &str,
) -> Result<String, Box<dyn std::error::Error + Send + Sync>> {
    generate_interim_review_at(keys, &gemini_generate_content_url(model), prompt, scope).await
}

pub(super) async fn generate_interim_review_at(
    keys: &GeminiKeys,
    url: &str,
    prompt: &str,
    scope: &str,
) -> Result<String, Box<dyn std::error::Error + Send + Sync>> {
    let request = content_request(
        &crate::agent::interim_system_instruction(),
        prompt,
        interim_generation_config(),
    );
    side_call_once(keys, url, &request, "interim", scope, true).await
}

/// A judgment read off to one side in JSON: the phase judge's, or the help
/// grade's, by the system instruction given, and counted under `surface`. One
/// attempt, like the interim review and for the same reasons. A call that
/// fails records nothing, and the next candidate turn asks again over the
/// same transcript tail.
pub(crate) async fn generate_phase_judgment_with_keys(
    keys: &GeminiKeys,
    model: &str,
    (system, surface): (&str, &str),
    prompt: &str,
    scope: &str,
) -> Result<String, Box<dyn std::error::Error + Send + Sync>> {
    let url = gemini_generate_content_url(model);
    judgment_at(keys, &url, system, surface, prompt, scope).await
}

/// The phase judge against a given endpoint, for the tests that stand one up.
#[cfg(test)]
pub(super) async fn generate_phase_judgment_at(
    keys: &GeminiKeys,
    url: &str,
    prompt: &str,
    scope: &str,
) -> Result<String, Box<dyn std::error::Error + Send + Sync>> {
    let system = crate::agent::phase_judge_system_instruction();
    judgment_at(keys, url, &system, "phase", prompt, scope).await
}

async fn judgment_at(
    keys: &GeminiKeys,
    url: &str,
    system: &str,
    surface: &str,
    prompt: &str,
    scope: &str,
) -> Result<String, Box<dyn std::error::Error + Send + Sync>> {
    let request = content_request(system, prompt, phase_judge_generation_config());

    // A rate limit is not reported against the key. Cooling it would take the
    // key off the report surface for every room in this process, and the judge,
    // which may run dozens of times an interview, would then be what left a
    // final report without a key. The next judgment simply asks again.
    side_call_once(keys, url, &request, surface, scope, false).await
}

/// The notes on the report's key moments: one attempt, beside the report
/// call rather than after it. A note that fails leaves the report without the
/// section and changes nothing else, so there is nothing worth a repair.
pub(crate) async fn generate_key_moments_with_keys(
    keys: &GeminiKeys,
    model: &str,
    prompt: &str,
    scope: &str,
) -> Result<String, Box<dyn std::error::Error + Send + Sync>> {
    generate_key_moments_at(keys, &gemini_generate_content_url(model), prompt, scope).await
}

pub(super) async fn generate_key_moments_at(
    keys: &GeminiKeys,
    url: &str,
    prompt: &str,
    scope: &str,
) -> Result<String, Box<dyn std::error::Error + Send + Sync>> {
    let request = content_request(
        &crate::agent::key_moments::key_moments_system_instruction(),
        prompt,
        key_moments_generation_config(),
    );

    // It runs beside the report on the same keys, so a rate limit here must not
    // cool the key the report is about to need.
    side_call_once(keys, url, &request, "moments", scope, false).await
}

/// Deterministic, and held to a schema: the server checks every quote before
/// a note reaches the report.
fn key_moments_generation_config() -> Value {
    json!({
        "responseMimeType": "application/json",
        "responseSchema": crate::agent::key_moments::key_moments_response_schema(),
        "maxOutputTokens": 2048,
        "thinkingConfig": { "thinkingBudget": 0 },
        "temperature": 0.0,
        "seed": GENERATION_SEED
    })
}

/// Deterministic, and JSON: the answer is read by the server, not a person.
fn phase_judge_generation_config() -> Value {
    json!({
        "responseMimeType": "application/json",
        "maxOutputTokens": 1024,
        "thinkingConfig": { "thinkingBudget": 0 },
        "temperature": 0.0,
        "seed": GENERATION_SEED
    })
}

/// Plain text and a small ceiling, where the report asks for JSON against a
/// schema. The prompt caps the answer at four lines; this caps what an answer
/// that ignores that can cost. Thinking is off for the reason it is off on the
/// report: the budget it spends comes out of the same allowance as the output.
/// The temperature is below the report's because this is note-taking, not
/// writing.
pub(super) fn interim_generation_config() -> Value {
    json!({
        "responseMimeType": "text/plain",
        "maxOutputTokens": 512,
        "thinkingConfig": { "thinkingBudget": 0 },
        "temperature": 0.2,
        "seed": GENERATION_SEED
    })
}

/// One attempt at a side call on the report keys: the interim review, the
/// phase judge, the key-moment notes or the peer observer, which differ only in
/// the request, the label and whether a rate limit cools the key.
pub(super) async fn side_call_once(
    keys: &GeminiKeys,
    url: &str,
    request: &Value,
    surface: &str,
    scope: &str,
    cool_on_quota: bool,
) -> Result<String, Box<dyn std::error::Error + Send + Sync>> {
    let api_key = keys.select_report()?;
    let result = generate_content_once(
        &api_key,
        url,
        request,
        INTERIM_ATTEMPT_TIMEOUT,
        &http_usage_label(surface, scope, 1, 0),
    )
    .await;
    if let Err(error) = &result
        && let Some(failure) = credential_failure(error.as_ref())
        && (cool_on_quota || failure != CredentialFailure::Quota)
    {
        keys.failed(&api_key, failure, ApiSurface::Report);
    }
    result
}
