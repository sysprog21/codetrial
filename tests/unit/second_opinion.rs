//! The `tests` module of `src/second_opinion.rs`, run against stub binaries on
//! a search path of the test's own, so no real tool is called and nothing is
//! spent. Every call runs inside `bwrap`; on a host without a working `bwrap`
//! the tests that run a call say so and stop.

use super::{Failure, Runner, Slot, claude_args, claude_reply, honors_no_file_mentions};
use serde_json::json;
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicUsize;

/// Flags no second-opinion command may carry: each widens what the tool can
/// do or read.
const FORBIDDEN_FLAGS: &[&str] = &[
    "--dangerously-skip-permissions",
    "--allow-dangerously-skip-permissions",
    "--add-dir",
    "--allowedTools",
    "--allowed-tools",
    "--mcp-config",
    "--plugin-dir",
    "--settings",
];

/// A private directory of stub binaries under a random name, created
/// exclusively with mode 0700 and removed when dropped.
struct Stubs {
    dir: PathBuf,
}

impl Drop for Stubs {
    fn drop(&mut self) {
        let _removed = std::fs::remove_dir_all(&self.dir);
    }
}

impl Stubs {
    fn new() -> Self {
        let name = crate::accounts::random_token(12).unwrap();
        let dir = std::env::temp_dir().join(format!("codetrial-second-opinion-test-{name}"));
        let mut builder = std::fs::DirBuilder::new();
        #[cfg(unix)]
        std::os::unix::fs::DirBuilderExt::mode(&mut builder, 0o700);
        builder.create(&dir).unwrap();
        Self { dir }
    }

    fn dir(&self) -> &Path {
        &self.dir
    }

    /// Writes an executable shell script named `name`, refusing to follow or
    /// overwrite anything already there. A `claude` stub answers `--version`
    /// as a version that honors `CLAUDE_CODE_DISABLE_FILE_MENTIONS`.
    fn script(&self, name: &str, body: &str) {
        if name == "claude" {
            let version = "[ \"$1\" = --version ] && { echo '2.1.333 (Claude Code)'; exit 0; }";
            self.raw_script(name, &format!("{version}\n{body}"));
        } else {
            self.raw_script(name, body);
        }
    }

    /// Writes an executable shell script named `name` exactly as given.
    fn raw_script(&self, name: &str, body: &str) {
        let path = self.dir().join(name);
        let _removed = std::fs::remove_file(&path);
        let mut file = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)
            .unwrap();
        std::io::Write::write_all(&mut file, format!("#!/bin/sh\n{body}\n").as_bytes()).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
    }

    /// A search path holding only the stubs: no `bwrap` on it.
    fn bare(&self) -> OsString {
        self.dir().as_os_str().to_owned()
    }

    /// A `claude` directory holding a login, shaped as the CLI writes it.
    fn logged_in(&self) -> OsString {
        let dir = self.dir().join("claude-login");
        std::fs::create_dir_all(&dir).unwrap();
        let login = serde_json::json!({"claudeAiOauth": {
            "accessToken": "test-token",
            "refreshToken": "test-refresh",
            "expiresAt": 1,
        }});
        std::fs::write(dir.join(".credentials.json"), login.to_string()).unwrap();
        dir.into_os_string()
    }

    /// A search path holding the stubs and the system's `bwrap`.
    fn bounded(&self) -> OsString {
        std::env::join_paths([self.dir().to_path_buf(), PathBuf::from("/usr/bin")]).unwrap()
    }
}

fn settings<'a>(pairs: &'a [(&'a str, &'a str)]) -> impl Fn(&str) -> Option<String> + 'a {
    move |name| {
        pairs
            .iter()
            .find(|(key, _)| *key == name)
            .map(|(_, value)| (*value).to_string())
    }
}

const CLAUDE: &[(&str, &str)] = &[
    ("CODETRIAL_SECOND_OPINION", "claude"),
    ("CODETRIAL_SECOND_OPINION_MODEL", "pinned-model"),
    ("CODETRIAL_SECOND_OPINION_TIMEOUT_S", "1"),
];

/// A runner on the stub tool with a 10-second limit: starting `bwrap` and the
/// stub can take most of a second on a loaded host, so a call expected to
/// answer is not held to the 1-second limit only the hang test needs.
fn runner(stubs: &Stubs) -> Runner {
    let mut pairs = CLAUDE.to_vec();
    pairs.retain(|(key, _)| *key != "CODETRIAL_SECOND_OPINION_TIMEOUT_S");
    pairs.push(("CODETRIAL_SECOND_OPINION_TIMEOUT_S", "10"));
    runner_with(stubs, &pairs)
}

/// A runner on the stub tool with the settings in `pairs`.
fn runner_with(stubs: &Stubs, pairs: &[(&str, &str)]) -> Runner {
    let path = stubs.bounded();
    let home = stubs.logged_in();
    Runner::from_settings(&settings(pairs), Some(path.as_os_str()), Some(&home))
        .unwrap()
        .unwrap()
}

/// Whether this host can run a call at all; says so when it cannot.
fn bwrap_works() -> bool {
    let works = Path::new("/usr/bin/bwrap").is_file()
        && std::process::Command::new("/usr/bin/bwrap")
            .args(["--ro-bind", "/", "/", "true"])
            .status()
            .is_ok_and(|status| status.success());

    // CI installs bubblewrap and lets it start, so a skip there would hide
    // every sandbox test; only a local host without it may skip.
    assert!(
        works || std::env::var_os("CI").is_none(),
        "no working bwrap on CI"
    );
    if !works {
        eprintln!("skipped: no working bwrap on this host");
    }
    works
}

#[test]
fn the_command_carries_the_least_privilege_flags_and_none_that_widen_it() {
    let claude = claude_args("pinned-model", "0.10", "{}");
    for flag in [
        "-p",
        "--strict-mcp-config",
        "--disable-slash-commands",
        "--no-session-persistence",
    ] {
        assert!(claude.iter().any(|arg| arg == flag), "{flag}");
    }
    let tools = claude.iter().position(|arg| arg == "--tools").unwrap();
    assert_eq!(
        claude[tools + 1],
        "",
        "an empty tool list, as a real argument"
    );
    assert!(!claude.iter().any(|arg| arg == "--permission-mode"));
    for forbidden in FORBIDDEN_FLAGS {
        assert!(!claude.iter().any(|arg| arg == forbidden), "{forbidden}");
    }
    assert!(
        !claude.iter().any(|arg| arg == "--bare"),
        "--bare reads auth only from a key, and CodeTrial holds none"
    );
}

#[test]
fn a_tool_that_cannot_be_held_to_least_privilege_is_unavailable() {
    // Only stub binaries on the search path, so the host's own tools never
    // decide the outcome.
    let stubs = Stubs::new();
    let path = stubs.bare();
    let path = Some(path.as_os_str());
    let home = stubs.logged_in();
    let home = Some(home.as_os_str());
    let off = Runner::from_settings(&settings(&[]), path, home).unwrap();
    assert!(off.is_none(), "off spawns nothing");
    for value in ["", " off "] {
        let off = Runner::from_settings(
            &settings(&[("CODETRIAL_SECOND_OPINION", value)]),
            path,
            home,
        );
        assert!(off.unwrap().is_none(), "{value:?} is off");
    }
    let unknown = [("CODETRIAL_SECOND_OPINION", "gemini")];
    assert_eq!(
        Runner::from_settings(&settings(&unknown), path, home).err(),
        Some(Failure::Unavailable("unknown CODETRIAL_SECOND_OPINION"))
    );
    let missing = Runner::from_settings(&settings(CLAUDE), path, home);
    assert_eq!(missing.err(), Some(Failure::Unavailable("not installed")));
    stubs.script("claude", "exit 0");
    let unbounded = Runner::from_settings(&settings(CLAUDE), path, home);
    assert_eq!(
        unbounded.err(),
        Some(Failure::Unavailable("no process boundary")),
        "outside the boundary, managed hooks would run with the user's access"
    );
    stubs.script("bwrap", "exit 1");
    let elsewhere = stubs.dir().join("elsewhere");
    for logged_out in [None, Some(elsewhere.as_os_str())] {
        assert_eq!(
            Runner::from_settings(&settings(CLAUDE), path, logged_out).err(),
            Some(Failure::Unavailable("not logged in")),
            "no key stands in for the operator's login"
        );
    }
    let unpinned = [CLAUDE[0]];
    assert_eq!(
        Runner::from_settings(&settings(&unpinned), path, home).err(),
        Some(Failure::Unavailable("no pinned model"))
    );
    assert!(
        Runner::from_settings(&settings(CLAUDE), path, home)
            .unwrap()
            .is_some()
    );
    let padded = [
        CLAUDE[0],
        ("CODETRIAL_SECOND_OPINION_MODEL", "pinned-model "),
    ];
    let trimmed = Runner::from_settings(&settings(&padded), path, home)
        .unwrap()
        .unwrap();
    assert_eq!(
        trimmed.model, "pinned-model",
        "a model read with a trailing newline is used without it"
    );
    let codex = [
        ("CODETRIAL_SECOND_OPINION", "codex"),
        ("CODETRIAL_SECOND_OPINION_MODEL", "pinned-model"),
    ];
    assert_eq!(
        Runner::from_settings(&settings(&codex), path, home).err(),
        Some(Failure::Unavailable("codex can read its own key"))
    );
}

#[test]
fn a_setting_out_of_range_is_refused_rather_than_replaced() {
    let stubs = Stubs::new();
    stubs.script("claude", "exit 0");
    stubs.script("bwrap", "exit 1");
    let path = stubs.bare();
    let home = stubs.logged_in();
    let range = Failure::Unavailable("a setting is out of range");
    let usd = Failure::Unavailable("bad CODETRIAL_SECOND_OPINION_MAX_USD");
    for (name, value, refusal) in [
        ("CODETRIAL_SECOND_OPINION_TIMEOUT_S", "300", &range),
        ("CODETRIAL_SECOND_OPINION_TIMEOUT_S", "0", &range),
        ("CODETRIAL_MAX_CONCURRENT_SECOND_OPINIONS", "many", &range),
        ("CODETRIAL_SECOND_OPINION_MAX_USD", "inf", &usd),
        ("CODETRIAL_SECOND_OPINION_MAX_USD", "-1", &usd),
        ("CODETRIAL_SECOND_OPINION_MAX_USD", "0", &usd),
    ] {
        let pairs = [CLAUDE[0], CLAUDE[1], (name, value)];
        let runner = Runner::from_settings(&settings(&pairs), Some(path.as_os_str()), Some(&home));
        assert_eq!(runner.err().as_ref(), Some(refusal), "{name}={value}");
    }
    // A positive cap is taken as written.
    let pairs = [
        CLAUDE[0],
        CLAUDE[1],
        ("CODETRIAL_SECOND_OPINION_MAX_USD", " 0.5 "),
    ];
    let runner = Runner::from_settings(&settings(&pairs), Some(path.as_os_str()), Some(&home))
        .ok()
        .flatten()
        .expect("a positive cap is accepted");
    assert_eq!(runner.max_usd, "0.5");
}

/// A failure is logged by its kind, which names it without the prompt or the
/// reply.
#[test]
fn a_failure_is_named_by_its_kind() {
    for (failure, kind) in [
        (Failure::Unavailable("not logged in"), "not logged in"),
        (Failure::Timeout, "timeout"),
        (Failure::Overflow, "overflow"),
        (Failure::Exited(Some(1)), "exited"),
        (Failure::Malformed, "malformed"),
    ] {
        assert_eq!(failure.category(), kind);
    }
}

#[test]
fn a_reply_must_hold_every_required_field() {
    assert_eq!(
        claude_reply(br#"{"result":"{\"verdict\":\"refuted\"}"}"#),
        Ok(json!({"verdict": "refuted"}))
    );
    assert_eq!(claude_reply(b"not json"), Err(Failure::Malformed));
    assert_eq!(
        claude_reply(br#"{"result":"[1, 2]"}"#),
        Err(Failure::Malformed)
    );
    assert_eq!(
        claude_reply(br#"{"is_error":true,"result":"budget exceeded"}"#),
        Err(Failure::Exited(None))
    );
    if !bwrap_works() {
        return;
    }
    let stubs = Stubs::new();
    stubs.script(
        "claude",
        r#"cat > /dev/null
printf '%s' '{"type":"result","is_error":false,"structured_output":{"verdict":"supported"}}'"#,
    );
    let schema = json!({"type": "object", "required": ["verdict"]});
    let runner = runner(&stubs);
    assert_eq!(
        runner.ask_blocking("prompt", &schema),
        Ok(json!({"verdict": "supported"}))
    );
    stubs.script(
        "claude",
        "cat > /dev/null\nprintf '%s' '{\"structured_output\":{}}'",
    );
    assert_eq!(
        self::runner(&stubs).ask_blocking("prompt", &schema),
        Err(Failure::Malformed),
        "a new runner, since the tool was replaced"
    );
    let nested = json!({
        "type": "object",
        "required": ["assessment"],
        "properties": {"assessment": {"type": "object", "required": ["verdict"]}},
    });
    assert_eq!(
        super::holds_required(json!({"assessment": {}}), &nested),
        Err(Failure::Malformed),
        "a required field is checked at every depth"
    );
    assert!(super::holds_required(json!({"assessment": {"verdict": "x"}}), &nested).is_ok());
    let rows = json!({
        "type": "object",
        "properties": {"rows": {"type": "array", "items": {"required": ["verdict"]}}},
    });
    assert_eq!(
        super::holds_required(json!({"rows": [{}]}), &rows),
        Err(Failure::Malformed),
        "array elements are checked too"
    );
    assert!(super::holds_required(json!({"rows": [{"verdict": "x"}]}), &rows).is_ok());
}

/// Where the CLI keeps its login, and when that location is refused: read
/// from an environment the test hands over, never the process's own.
#[test]
fn the_login_directory_is_the_clis_own_and_never_a_broad_one() {
    let stubs = Stubs::new();
    let root = stubs.dir().to_path_buf();
    let (home, profile, inside) = (root.join("home"), root.join("profile"), root.join("work"));
    for dir in [&home, &profile, &inside] {
        std::fs::create_dir_all(dir).unwrap();
    }
    let env = |pairs: Vec<(&'static str, OsString)>| {
        move |name: &str| {
            pairs
                .iter()
                .find(|(key, _)| *key == name)
                .map(|(_, value)| value.clone())
        }
    };
    let dir_in = |pairs, cwd: Option<PathBuf>| super::claude_dir_in(&env(pairs), cwd);
    let home_os = home.clone().into_os_string();
    assert_eq!(
        dir_in(vec![("HOME", home_os.clone())], None),
        Ok(home.join(".claude").into_os_string())
    );
    assert_eq!(dir_in(vec![], None), Err("not logged in"));
    assert_eq!(
        dir_in(vec![("CLAUDE_SECURESTORAGE_CONFIG_DIR", "x".into())], None),
        Err("credentials kept elsewhere")
    );
    assert_eq!(
        dir_in(vec![("CLAUDE_CONFIG_DIR", OsString::new())], None),
        Err("empty CLAUDE_CONFIG_DIR")
    );
    let own = vec![
        ("HOME", home_os.clone()),
        ("CLAUDE_CONFIG_DIR", profile.clone().into()),
    ];
    assert_eq!(
        dir_in(own, Some(inside.clone())),
        Ok(profile.into_os_string())
    );
    // One that holds the home, or only the working directory, is too broad.
    let broad = vec![
        ("HOME", home_os),
        ("CLAUDE_CONFIG_DIR", root.clone().into()),
    ];
    assert_eq!(dir_in(broad, None), Err("profile directory too broad"));
    let cwd_only = vec![("CLAUDE_CONFIG_DIR", root.into())];
    assert_eq!(
        dir_in(cwd_only, Some(inside)),
        Err("profile directory too broad")
    );
    // The process's own answer is a real location or a reason, never empty.
    assert_ne!(super::claude_dir(), Ok(OsString::new()));
}

/// The one line that says the runner is unavailable names a refused
/// directory's reason when the lookup only found no login.
#[test]
fn an_unavailable_runner_says_why_its_directory_was_refused() {
    let no_login = Failure::Unavailable("not logged in");
    assert_eq!(
        super::unavailable_reason(&no_login, &Err("empty CLAUDE_CONFIG_DIR")),
        "empty CLAUDE_CONFIG_DIR"
    );
    assert_eq!(
        super::unavailable_reason(&no_login, &Ok("dir".into())),
        "not logged in"
    );
    assert_eq!(
        super::unavailable_reason(&Failure::Timeout, &Err("x")),
        "timeout"
    );
}

#[test]
fn a_hang_is_killed_and_an_overflow_is_cut_off() {
    if !bwrap_works() {
        return;
    }
    let stubs = Stubs::new();
    stubs.script("claude", "sleep 60 &\nwait");
    let hanging = runner_with(&stubs, CLAUDE);
    let started = std::time::Instant::now();
    assert_eq!(hanging.ask_blocking("p", &json!({})), Err(Failure::Timeout));
    assert!(started.elapsed() < std::time::Duration::from_secs(5));

    // Past the limit ends the run at once, even while the tool keeps running.
    stubs.script("claude", "head -c 70000 /dev/zero | tr '\\0' 'x'\nsleep 60");
    let started = std::time::Instant::now();
    assert_eq!(
        runner(&stubs).ask_blocking("p", &json!({})),
        Err(Failure::Overflow)
    );

    // Two bwrap starts (the version check, then the call) fit well inside this,
    // and the cut-off stays far from the 10 s limit and the sleep.
    assert!(started.elapsed() < std::time::Duration::from_secs(5));

    // A reply of exactly the limit is still read: 33 bytes of reply padded with
    // spaces to 64 KiB.
    stubs.script(
        "claude",
        "printf '%s' '{\"structured_output\":{\"ok\":true}}'\nhead -c 65503 /dev/zero | tr '\\0' ' '",
    );
    assert!(runner(&stubs).ask_blocking("p", &json!({})).is_ok());

    // A reply given without reading the whole prompt is refused.
    stubs.script(
        "claude",
        "printf '%s' '{\"structured_output\":{\"ok\":true}}'",
    );
    let large = "x".repeat(1 << 20);
    assert_eq!(
        runner(&stubs).ask_blocking(&large, &json!({})),
        Err(Failure::Exited(None))
    );

    // A tool that writes before it reads does not stall on a large prompt.
    stubs.script(
        "claude",
        "head -c 60000 /dev/zero | tr '\\0' ' '\ncat > /dev/null\nprintf '%s' '{\"structured_output\":{\"ok\":true}}'",
    );
    let started = std::time::Instant::now();
    assert_eq!(
        runner(&stubs).ask_blocking(&large, &json!({})),
        Ok(json!({"ok": true})),
        "neither pipe stalled"
    );
    assert!(started.elapsed() < std::time::Duration::from_secs(2));
}

#[test]
fn the_tool_sees_only_its_allowlisted_environment_and_no_file_outside() {
    if !bwrap_works() {
        return;
    }
    let stubs = Stubs::new();
    // Beside the stub, so only binding the whole directory would show it.
    let sentinel = stubs.dir().join("sentinel");
    std::fs::write(&sentinel, "secret").unwrap();
    let home = std::env::var("HOME").unwrap_or_default();
    stubs.script(
        "claude",
        &format!(
            r#"cat > /dev/null
names=$(env | sed 's/=.*//' | sort | tr '\n' ' ')
if [ -r {sentinel} ]; then seen=yes; else seen=no; fi
if [ -n '{home}' ] && [ -d '{home}' ]; then home=yes; else home=no; fi
if [ -d /usr/local ]; then local=yes; else local=no; fi
if [ -d /etc/ssl/private ]; then private=yes; else private=no; fi
if [ -r /work/.claude/.credentials.json ]; then read=yes; else read=no; fi
if (: >> /work/.claude/.credentials.json) 2>/dev/null; then write=yes; else write=no; fi
if env | grep -q test-token; then token=yes; else token=no; fi
printf '{{"structured_output":{{"names":"%s","sentinel":"%s","home":"%s","local":"%s","private":"%s","read":"%s","write":"%s","token":"%s","mentions":"%s"}}}}' "$names" "$seen" "$home" "$local" "$private" "$read" "$write" "$token" "$CLAUDE_CODE_DISABLE_FILE_MENTIONS""#,
            sentinel = sentinel.display(),
        ),
    );
    let view = runner(&stubs).ask_blocking("p", &json!({})).unwrap();
    assert_eq!(view["sentinel"], "no", "a file beside the binary is hidden");
    assert_eq!(view["home"], "no", "the real home is hidden");
    assert_eq!(view["local"], "no", "/usr/local is not bound");
    assert_eq!(view["private"], "no", "/etc/ssl/private is not bound");
    assert_eq!(
        view["read"], "yes",
        "the tool signs in from its own directory"
    );
    assert_eq!(view["write"], "yes", "where it may renew its login");
    assert_eq!(view["token"], "no", "no token is read or handed over");
    assert_eq!(view["mentions"], "1", "file mentions are off");
    let allowed = [
        "CLAUDE_CODE_DISABLE_FILE_MENTIONS",
        "CLAUDE_CODE_SAFE_MODE",
        "HOME",
        "LANG",
        "PATH",
        "TMPDIR",
        "PWD",
        "OLDPWD",
        "SHLVL",
        "_",
    ];
    for name in view["names"].as_str().unwrap().split_whitespace() {
        assert!(allowed.contains(&name), "{name} was inherited");
    }
}

#[test]
fn the_call_caps_hold() {
    let held = AtomicUsize::new(0);
    let first = Slot::take(&held, 1).unwrap();
    assert!(
        Slot::take(&held, 1).is_none(),
        "the concurrent cap is spent"
    );
    drop(first);
    assert!(
        Slot::take(&held, 1).is_some(),
        "a finished call gives its slot back"
    );
}

/// A tool too old to honor `CLAUDE_CODE_DISABLE_FILE_MENTIONS`, or whose
/// version cannot be read, is unavailable at its first call, before any prompt
/// reaches it: the prompt carries candidate text and the login is in reach.
#[test]
fn a_tool_too_old_to_turn_file_mentions_off_is_unavailable() {
    if !bwrap_works() {
        return;
    }
    for version in ["2.1.298 (Claude Code)", "1.9.999", "unknown", ""] {
        let stubs = Stubs::new();
        stubs.raw_script(
            "claude",
            &format!(
                "[ \"$1\" = --version ] && {{ echo '{version}'; exit 0; }}\necho asked >&2; exit 1"
            ),
        );
        let runner = runner(&stubs);
        assert_eq!(
            runner.ask_blocking("p", &json!({})).err(),
            Some(Failure::Unavailable("too old")),
            "{version:?}"
        );
    }
}

/// The version floor reads three whole numbers and nothing looser.
#[test]
fn the_version_floor_reads_three_whole_numbers() {
    for (version, honors) in [
        ("2.1.299 (Claude Code)", true),
        ("2.1.333", true),
        ("3.0.0", true),
        ("2.1.298", false),
        ("3", false),
        ("2.1", false),
        ("2.1.299.1", false),
        ("2.1.x", false),
        ("", false),
    ] {
        assert_eq!(
            honors_no_file_mentions(version.as_bytes()),
            honors,
            "{version:?}"
        );
    }
}

/// A binary replaced after its version was read, which could be an older one,
/// runs no call until the server restarts and reads it again.
#[test]
fn a_tool_replaced_after_its_check_runs_no_call() {
    if !bwrap_works() {
        return;
    }
    let stubs = Stubs::new();
    stubs.script(
        "claude",
        r#"cat > /dev/null; printf '{"structured_output":{}}'"#,
    );
    let runner = runner(&stubs);
    assert!(runner.ask_blocking("p", &json!({})).is_ok());
    stubs.script(
        "claude",
        r#"cat > /dev/null; printf '{"structured_output":{}}'"#,
    );
    assert_eq!(
        runner.ask_blocking("p", &json!({})).err(),
        Some(Failure::Unavailable("tool replaced"))
    );
}
