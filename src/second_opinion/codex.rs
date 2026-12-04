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
