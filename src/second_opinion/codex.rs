//! Invocation of the Codex release whose app-server environment semantics
//! the runner uses. The provider binary is the only package file mounted.

use super::Failure;
use std::path::PathBuf;
use std::process::Command;

pub(super) fn supported_version(stdout: &[u8]) -> bool {
    std::str::from_utf8(stdout).is_ok_and(|version| version.trim() == "codex-cli 0.173.0")
}

/// The standalone release or the native executable behind npm's launcher.
pub(super) fn native_binary(program: PathBuf, architecture: &str) -> Result<PathBuf, Failure> {
    if !program.ends_with("bin/codex.js") {
        return Ok(program);
    }
    let missing = Failure::Unavailable("native codex binary missing");
    let package = program
        .parent()
        .and_then(|bin| bin.parent())
        .ok_or(missing.clone())?;
    let npm_arch = match architecture {
        "x86_64" => "x64",
        "aarch64" => "arm64",
        _ => return Err(missing),
    };
    let platform = format!("@openai/codex-linux-{npm_arch}");
    let binary = format!("vendor/{architecture}-unknown-linux-musl/bin/codex");
    package
        .ancestors()
        .map(|dir| dir.join("node_modules").join(&platform).join(&binary))
        .chain(std::iter::once(package.join(&binary)))
        .find(|candidate| candidate.is_file())
        .and_then(|candidate| candidate.canonicalize().ok())
        .ok_or(missing)
}

pub(super) fn configure(command: &mut Command) {
    command.args(["app-server", "--stdio", "--strict-config"]);
    configure_options(command);
}

fn configure_options(command: &mut Command) {
    for setting in [
        "forced_login_method=\"chatgpt\"",
        "cli_auth_credentials_store=\"file\"",
        "web_search=\"disabled\"",
        "agents.enabled=false",
        "project_doc_max_bytes=0",
        "history.persistence=\"none\"",
        "skills.bundled.enabled=false",
        "skills.include_instructions=false",
        "tools.update_plan.enabled=false",
        "tools.experimental_request_user_input.enabled=false",
    ] {
        command.args(["-c", setting]);
    }
    for feature in [
        "apps",
        "plugins",
        "remote_plugin",
        "hooks",
        "image_generation",
        "browser_use",
        "computer_use",
        "in_app_browser",
        "shell_tool",
        "unified_exec",
        "view_image",
        "skill_search",
        "tool_suggest",
        "code_mode",
        "multi_agent_v2",
        "goals",
        "sleep_tool",
    ] {
        command.args(["--disable", feature]);
    }
}

// These entries are still reported enabled by the pinned CLI after the
// capability flags are disabled. An app-server thread still gets no execution
// environment, even when the feature list reports unified_exec.
const DOCUMENT_FEATURES: &[&str] = &[
    "daemon_updates",
    "item_ids",
    "realtime_conversation",
    "resize_all_images",
    "terminal_resize_reflow",
    "tool_search_always_defer_mcp_tools",
    "tui_app_server",
    "unified_exec",
    "worktrees",
];

pub(super) fn document_options(command: &mut Command) {
    for feature in [
        "api_key_cyber_access_programs",
        "api_key_model_discovery",
        "auth_elicitation",
        "bedrock_setup_wizard",
        "browser_annotation_api",
        "browser_use_external",
        "browser_use_full_cdp_access",
        "cli_daybreak",
        "code_mode_host",
        "code_mode_host_output_truncation",
        "code_mode_interrupt",
        "collaboration_modes",
        "compaction_image_budget",
        "content_item_kinds",
        "daemon_auto_start",
        "deferred_tool_world_state",
        "enable_request_compression",
        "fast_mode",
        "guardian_approval",
        "guardian_include_additional_context",
        "guardian_reuse_parent_compaction",
        "in_app_chat",
        "in_app_dictation",
        "in_app_local_automation",
        "in_app_updates",
        "in_app_voice",
        "incremental_tools",
        "incremental_tools_legacy",
        "incremental_tools_legacy_gcp",
        "instant_interrupt",
        "mcp_connection_sharing",
        "mcp_lazy_stdio_startup",
        "mcp_oauth_refresh_coordination",
        "mentions_v2",
        "multi_agent",
        "plugin_sharing",
        "prediction_preserve_parent_tools",
        "reasoning_effort_override",
        "retain_client_tool_outputs",
        "shell_snapshot",
        "skill_mcp_dependency_install",
        "sqlite",
        "steer",
        "system_proxy_fallback",
        "tool_call_mcp_elicitation",
        "tui_workspace",
        "ultrafast_mode",
        "unbounded_connection_retries",
        "unified_exec_tty",
        "unified_image_budget",
        "untrusted_as_tool_output",
        "workspace_dependencies",
        "write_stdin_approval",
    ] {
        command.args(["--disable", feature]);
    }
}

pub(super) fn configure_document_probe(command: &mut Command) {
    command.args(["features", "list"]);
    configure_options(command);
    document_options(command);
}

pub(super) fn document_features(stdout: &[u8]) -> Result<(), Failure> {
    let refusal = Failure::Unavailable("unsupported codex features");
    let features = std::str::from_utf8(stdout).map_err(|_| refusal.clone())?;
    if features.trim().is_empty() {
        return Err(refusal);
    }
    for line in features.lines() {
        let mut parts = line.split_whitespace();
        let Some(name) = parts.next() else {
            return Err(refusal);
        };
        match parts.last() {
            Some("false") => {}
            Some("true") if DOCUMENT_FEATURES.contains(&name) => {}
            _ => return Err(refusal),
        }
    }
    Ok(())
}

#[cfg(test)]
#[path = "../../tests/unit/second_opinion/codex_features.rs"]
mod tests;
