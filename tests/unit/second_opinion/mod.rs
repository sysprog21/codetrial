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

fn configured(
    lookup: &dyn Fn(&str) -> Option<String>,
    path: Option<&std::ffi::OsStr>,
    home: Option<&std::ffi::OsStr>,
) -> Result<Option<Runner>, Failure> {
    super::discover(lookup, path, &|_| {
        home.map(PathBuf::from).ok_or("not logged in")
    })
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
    configured(&settings(pairs), Some(path.as_os_str()), Some(&home))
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

    // CI's Linux lanes install bubblewrap and let it start, so a skip there
    // would hide every sandbox test. bubblewrap is Linux-only, so a local host
    // without it and CI's macOS leg skip.
    assert!(
        works || !cfg!(target_os = "linux") || std::env::var_os("CI").is_none(),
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
    let off = configured(&settings(&[]), path, home).unwrap();
    assert!(off.is_none(), "off spawns nothing");
    for value in ["", " off "] {
        let off = configured(
            &settings(&[("CODETRIAL_SECOND_OPINION", value)]),
            path,
            home,
        );
        assert!(off.unwrap().is_none(), "{value:?} is off");
    }
    let unknown = [("CODETRIAL_SECOND_OPINION", "gemini")];
    assert_eq!(
        configured(&settings(&unknown), path, home).err(),
        Some(Failure::Unavailable("unknown CODETRIAL_SECOND_OPINION"))
    );
    let missing = configured(&settings(CLAUDE), path, home);
    assert_eq!(missing.err(), Some(Failure::Unavailable("not installed")));
    stubs.script("claude", "exit 0");
    let unbounded = configured(&settings(CLAUDE), path, home);
    assert_eq!(
        unbounded.err(),
        Some(Failure::Unavailable("no process boundary")),
        "outside the boundary, managed hooks would run with the user's access"
    );
    stubs.script("bwrap", "exit 1");
    let elsewhere = stubs.dir().join("elsewhere");
    for logged_out in [None, Some(elsewhere.as_os_str())] {
        assert_eq!(
            configured(&settings(CLAUDE), path, logged_out).err(),
            Some(Failure::Unavailable("not logged in")),
            "no key stands in for the operator's login"
        );
    }
    let unpinned = [CLAUDE[0]];
    assert_eq!(
        configured(&settings(&unpinned), path, home).err(),
        Some(Failure::Unavailable("no pinned model"))
    );
    let claude = configured(&settings(CLAUDE), path, home).unwrap().unwrap();
    // Help grades go to Claude alone; Codex reads only documents.
    assert!(claude.accepts_help_grade());
    let padded = [
        CLAUDE[0],
        ("CODETRIAL_SECOND_OPINION_MODEL", "pinned-model "),
    ];
    let trimmed = configured(&settings(&padded), path, home).unwrap().unwrap();
    assert_eq!(
        trimmed.model, "pinned-model",
        "a model read with a trailing newline is used without it"
    );
    let codex = [
        ("CODETRIAL_SECOND_OPINION", "codex"),
        ("CODETRIAL_SECOND_OPINION_MODEL", "pinned-model"),
    ];
    assert_eq!(
        configured(&settings(&codex), path, home).err(),
        Some(Failure::Unavailable("not installed"))
    );
}

#[test]
fn codex_requires_its_own_login_and_refuses_an_unenforceable_budget() {
    let stubs = Stubs::new();
    stubs.script("codex", "exit 0");
    stubs.script("bwrap", "exit 1");
    let path = stubs.bare();
    let home = stubs.logged_in();
    let mut pairs = vec![
        ("CODETRIAL_SECOND_OPINION", "codex"),
        ("CODETRIAL_SECOND_OPINION_MODEL", "pinned-model"),
    ];
    let configured =
        |pairs: &[(&str, &str)]| configured(&settings(pairs), Some(&path), Some(&home));
    assert_eq!(
        configured(&pairs).err(),
        Some(Failure::Unavailable("not logged in"))
    );
    std::fs::write(Path::new(&home).join("auth.json"), "{}").unwrap();
    assert!(configured(&pairs).unwrap().is_some());
    pairs.push(("CODETRIAL_SECOND_OPINION_MAX_USD", "0.1"));
    assert_eq!(
        configured(&pairs).err(),
        Some(Failure::Unavailable("codex has no dollar cap"))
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
        let runner = configured(&settings(&pairs), Some(path.as_os_str()), Some(&home));
        assert_eq!(runner.err().as_ref(), Some(refusal), "{name}={value}");
    }
    // A positive cap is taken as written.
    let pairs = [
        CLAUDE[0],
        CLAUDE[1],
        ("CODETRIAL_SECOND_OPINION_MAX_USD", " 0.5 "),
    ];
    let runner = configured(&settings(&pairs), Some(path.as_os_str()), Some(&home))
        .ok()
        .flatten()
        .expect("a positive cap is accepted");
    assert!(matches!(runner.backend, super::Backend::Claude { max_usd } if max_usd == "0.5"));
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
    std::fs::create_dir_all(home.join(".claude")).unwrap();
    let env = |pairs: Vec<(&'static str, OsString)>| {
        move |name: &str| {
            pairs
                .iter()
                .find(|(key, _)| *key == name)
                .map(|(_, value)| value.clone())
        }
    };
    let primary = inside.join("codetrial.env.local");
    std::fs::write(&primary, b"fixture").unwrap();
    let dir_in = |pairs, cwd: Option<PathBuf>| super::claude_dir_in(&env(pairs), cwd, &primary);
    let home_os = home.clone().into_os_string();
    assert_eq!(
        dir_in(vec![("HOME", home_os.clone())], None),
        Ok(home
            .join(".claude")
            .canonicalize()
            .unwrap()
            .into_os_string())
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
        Ok(profile.canonicalize().unwrap().into_os_string())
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
    assert_ne!(super::claude_dir(&primary), Ok(OsString::new()));
}

/// The login mount excludes provider files even when the operator uses a
/// custom config path or either path reaches its directory through a link.
#[test]
fn the_login_mount_excludes_the_servers_configuration() {
    let stubs = Stubs::new();
    let root = stubs.dir();
    let checkout = root.join("checkout");
    let config = checkout.join("config");
    let nested = config.join("profile");
    std::fs::create_dir_all(&nested).unwrap();
    let primary = config.join("codetrial.env.local");
    std::fs::write(&primary, b"fixture").unwrap();
    std::fs::write(config.join(super::LOGIN_FILE), b"fixture").unwrap();

    let check = |profile: &Path, primary: &Path| {
        let env = |name: &str| (name == "CLAUDE_CONFIG_DIR").then(|| profile.into());
        super::claude_dir_in(&env, Some(root.to_owned()), primary)
    };
    for profile in [&config, &checkout, &nested] {
        assert_eq!(
            check(profile, &primary),
            Err("profile overlaps server config")
        );
    }
    assert_eq!(
        check(&nested, &root.join("missing.env")),
        Err("unresolved server config")
    );
    #[cfg(unix)]
    {
        let alias = root.join("alias");
        std::os::unix::fs::symlink(&nested, &alias).unwrap();
        assert_eq!(
            check(&alias, &primary),
            Err("profile overlaps server config")
        );

        let profile = root.join("profile");
        std::fs::create_dir(&profile).unwrap();
        let linked_file = profile.join("custom.env");
        std::fs::write(&linked_file, b"fixture").unwrap();
        let config_link = config.join("custom.env");
        std::os::unix::fs::symlink(&linked_file, &config_link).unwrap();
        assert_eq!(
            check(&profile, &config_link),
            Err("profile overlaps server config")
        );
    }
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

    // Longer than the first by its comment line: a rewrite can reuse the inode
    // within one modification-time tick, and the size alone then tells the two
    // apart.
    stubs.script(
        "claude",
        r#"# replaced
cat > /dev/null; printf '{"structured_output":{}}'"#,
    );
    assert_eq!(
        runner.ask_blocking("p", &json!({})).err(),
        Some(Failure::Unavailable("tool replaced"))
    );
}

/// A version check that panicked leaves its lock poisoned, and the cached
/// answer is written whole, so the next call reads past the poison. Taking it
/// for a check still under way refused every call until the server restarted,
/// in a line that named the wrong cause.
#[test]
fn a_panicked_version_check_does_not_refuse_every_later_call() {
    if !bwrap_works() {
        return;
    }
    let stubs = Stubs::new();
    stubs.script(
        "claude",
        r#"cat > /dev/null; printf '{"structured_output":{}}'"#,
    );
    let runner = runner(&stubs);
    let poisoned = std::thread::scope(|scope| {
        scope
            .spawn(|| {
                let _held = runner.version_check.lock();
                panic!("a check that panicked while holding the lock");
            })
            .join()
    });
    assert!(poisoned.is_err() && runner.version_check.is_poisoned());
    assert_eq!(runner.ask_blocking("p", &json!({})), Ok(json!({})));
}

#[test]
fn codex_checks_features_before_reading_a_document_in_its_ephemeral_profile() {
    if !bwrap_works() {
        return;
    }
    let stubs = Stubs::new();
    let store = stubs.dir().join("auth");
    let mut builder = std::fs::DirBuilder::new();
    #[cfg(unix)]
    std::os::unix::fs::DirBuilderExt::mode(&mut builder, 0o700);
    builder.create(&store).unwrap();
    std::fs::write(store.join("auth.json"), "{}").unwrap();
    let peer = r#"
import json, os, sys
def read():
    return json.loads(input())
def emit(**message):
    print(json.dumps(message), flush=True)
def respond(request, **fields):
    emit(id=request["id"], result=fields)
assert os.environ["CODEX_HOME"] == "/work/.codex"
assert os.path.realpath("/work/.codex/auth.json") == "/login/auth.json"
assert "CLAUDE_CODE_SAFE_MODE" not in os.environ
assert sys.argv[1:3] == ["app-server", "--stdio"]
assert "forced_login_method=\"chatgpt\"" in sys.argv
assert "web_search=\"disabled\"" in sys.argv
assert "shell_tool" in sys.argv
assert sys.argv[sys.argv.index("in_app_chat") - 1] == "--disable"
respond(read(), userAgent="fixture")
assert read()["method"] == "initialized"
account = read()
assert account["method"] == "account/read"
respond(account, account={"type":"chatgpt"})
thread = read()
assert thread["params"]["environments"] == []
respond(thread, thread={"id":"t","ephemeral":True}, approvalPolicy="never", sandbox={"type":"readOnly"}, model="pinned-model", modelProvider="openai", instructionSources=[])
turn = read()
assert turn["params"]["environments"] == []
assert json.loads(turn["params"]["input"][0]["text"]) == [{"id":42, "kind":"projects", "text":"Indexed logs 3x faster."}]
assert turn["params"]["outputSchema"]["required"] == ["ids"]
respond(turn, turn={"id":"u","status":"inProgress"})
emit(method="item/completed", params={"threadId":"t","turnId":"u","item":{"id":"i","type":"agentMessage","text":"{\"ids\":[42]}"}})
emit(method="turn/completed", params={"threadId":"t","turn":{"id":"u","status":"completed","items":[]}})
"#;

    // The peer takes the protocol on stdin, so its program is a separate
    // argument.
    assert!(!peer.contains('\''));
    stubs.raw_script(
        "codex",
        &format!(
            r#"[ "$1" = --version ] && {{ echo 'codex-cli 0.173.0'; exit 0; }}
[ "$1:$2" = features:list ] && {{ echo 'item_ids stable true'; exit 0; }}
exec python3 -I -c '{peer}' "$@""#
        ),
    );
    let path = stubs.bounded();
    let runner = configured(
        &settings(&[("CODETRIAL_SECOND_OPINION", "codex"), CLAUDE[1]]),
        Some(&path),
        Some(store.as_os_str()),
    )
    .unwrap()
    .unwrap();
    assert!(!runner.accepts_help_grade());
    let input = r#"[{"id":42,"kind":"projects","text":"Indexed logs 3x faster."}]"#;
    let schema = json!({"required":["ids"]});
    assert_eq!(
        runner.ask_document_blocking(input, &schema),
        Ok(json!({"ids":[42]}))
    );

    stubs.raw_script(
        "codex",
        r#"[ "$1" = --version ] && { echo 'codex-cli 0.173.0'; exit 0; }
[ "$1:$2" = features:list ] && { echo 'unexpected stable true'; exit 0; }
exit 9"#,
    );
    let refused = configured(
        &settings(&[("CODETRIAL_SECOND_OPINION", "codex"), CLAUDE[1]]),
        Some(&path),
        Some(store.as_os_str()),
    )
    .unwrap()
    .unwrap();
    assert_eq!(
        refused.ask_document_blocking(input, &schema),
        Err(Failure::Unavailable("unsupported codex features"))
    );
}

#[test]
fn codex_disables_tools_and_uses_only_the_file_backed_chatgpt_login() {
    let mut command = std::process::Command::new("codex");
    super::codex::configure(&mut command);
    let argv: Vec<_> = command
        .get_args()
        .map(|arg| arg.to_str().unwrap())
        .collect();
    assert!(argv.starts_with(&["app-server", "--stdio", "--strict-config"]));
    for setting in [
        "forced_login_method=\"chatgpt\"",
        "cli_auth_credentials_store=\"file\"",
        "web_search=\"disabled\"",
        "agents.enabled=false",
        "skills.bundled.enabled=false",
        "skills.include_instructions=false",
        "project_doc_max_bytes=0",
        "history.persistence=\"none\"",
        "tools.update_plan.enabled=false",
        "tools.experimental_request_user_input.enabled=false",
    ] {
        assert!(
            argv.windows(2).any(|pair| pair == ["-c", setting]),
            "{setting}"
        );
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
        assert!(
            argv.windows(2).any(|pair| pair == ["--disable", feature]),
            "{feature}"
        );
    }
}

#[test]
fn codex_checks_the_exact_app_server_release() {
    for version in [
        "0.173.0",
        "codex-cli 0.172.0",
        "codex-cli 0.174.0",
        "codex-cli 0.173.0-dev",
    ] {
        assert!(!super::codex::supported_version(version.as_bytes()));
    }
    assert!(super::codex::supported_version(b"codex-cli 0.173.0\n"));
}

#[test]
fn npm_launcher_resolves_to_the_pinned_releases_native_executable() {
    let stubs = Stubs::new();
    let modules = stubs.dir().join("node_modules/@openai");
    let package = modules.join("codex");
    let launcher = package.join("bin/codex.js");
    let missing = Failure::Unavailable("native codex binary missing");
    for (arch, npm_arch) in [("x86_64", "x64"), ("aarch64", "arm64")] {
        assert_eq!(
            super::codex::native_binary(launcher.clone(), arch),
            Err(missing.clone())
        );
        let relative = format!("vendor/{arch}-unknown-linux-musl/bin/codex");
        for root in [
            package.clone(),
            modules.join(format!("codex-linux-{npm_arch}")),
        ] {
            let native = root.join(&relative);
            std::fs::create_dir_all(native.parent().unwrap()).unwrap();
            std::fs::write(&native, "native fixture").unwrap();
            assert_eq!(
                super::codex::native_binary(launcher.clone(), arch).unwrap(),
                native.canonicalize().unwrap()
            );
        }
    }
    assert_eq!(
        super::codex::native_binary(launcher, "riscv64"),
        Err(missing)
    );
}

#[test]
fn auto_discovers_each_cli_and_requires_one_eligible_runner() {
    let stubs = Stubs::new();
    let path = stubs.bare();
    let home = stubs.logged_in();
    let store = stubs.dir().join("codex-login");
    let mut builder = std::fs::DirBuilder::new();
    #[cfg(unix)]
    std::os::unix::fs::DirBuilderExt::mode(&mut builder, 0o700);
    builder.create(&store).unwrap();
    std::fs::write(store.join("auth.json"), "{}").unwrap();
    let select = |mode| {
        super::discover(
            &settings(&[("CODETRIAL_SECOND_OPINION", mode), CLAUDE[1]]),
            Some(&path),
            &|tool| {
                Ok(if tool == "codex" {
                    store.clone()
                } else {
                    PathBuf::from(&home)
                })
            },
        )
    };
    assert_eq!(
        select("auto").err(),
        Some(Failure::Unavailable("no eligible CLI"))
    );
    stubs.script("agy", "exit 9");
    assert_eq!(
        select("agy").err(),
        Some(Failure::Unavailable("agy adapter unavailable"))
    );
    assert_eq!(
        select("auto").err(),
        Some(Failure::Unavailable("no eligible CLI"))
    );
    if !bwrap_works() {
        return;
    }
    #[cfg(unix)]
    std::os::unix::fs::symlink("/usr/bin/bwrap", stubs.dir().join("bwrap")).unwrap();
    stubs.script("claude", "exit 9");
    assert_eq!(select("auto").unwrap().unwrap().backend.name(), "claude");
    stubs.script("codex", "echo codex-cli 0.172.0");
    assert_eq!(select("auto").unwrap().unwrap().backend.name(), "claude");
    stubs.script("codex", "echo codex-cli 0.173.0");
    assert_eq!(
        select("auto").err(),
        Some(Failure::Unavailable(
            "multiple eligible CLIs; choose one explicitly"
        ))
    );
    assert_eq!(select("codex").unwrap().unwrap().backend.name(), "codex");
    stubs.raw_script("claude", "echo 1.0.0");
    assert_eq!(select("auto").unwrap().unwrap().backend.name(), "codex");
}

#[cfg(unix)]
#[test]
fn discovery_skips_nonexecutables_and_off_skips_login_lookup() {
    let stubs = Stubs::new();
    let second = Stubs::new();
    std::fs::write(stubs.dir().join("claude"), "placeholder").unwrap();
    second.script("claude", "exit 0");
    let path = std::env::join_paths([stubs.dir(), second.dir()]).unwrap();
    assert_eq!(
        crate::child::find_on("claude", &path),
        Some(second.dir().join("claude"))
    );
    let off = super::discover(&settings(&[]), Some(&path), &|_| {
        panic!("off checked a login")
    });
    assert!(off.unwrap().is_none());
    let bad = super::discover(&settings(CLAUDE), Some(&path), &|_| {
        Err("profile overlaps server config")
    });
    assert_eq!(
        bad.err(),
        Some(Failure::Unavailable("profile overlaps server config"))
    );
}

/// Each selection gets a fresh process because the production runner is
/// initialized once. The npm launcher and the two login stores are distinct.
#[cfg(unix)]
#[test]
fn shared_selects_each_tools_own_login_and_executable() {
    use std::os::unix::fs::DirBuilderExt;

    const SELECTED: &str = "CODETRIAL_TEST_SHARED_SECOND_OPINION";
    if let Ok(tool) = std::env::var(SELECTED) {
        let root = std::env::current_dir().unwrap();
        let settings = std::collections::BTreeMap::from([
            ("CODETRIAL_SECOND_OPINION".into(), tool.clone()),
            ("CODETRIAL_SECOND_OPINION_MODEL".into(), "fixture".into()),
            (
                "CODETRIAL_CODEX_HOME".into(),
                root.join("codex-login").to_str().unwrap().into(),
            ),
        ]);
        let config = root.join("server/custom.env");
        let runner = super::shared(&settings, Some(&config)).expect("fixture selects a runner");
        assert_eq!(runner.login, root.join(format!("{tool}-login")));
        assert_eq!(runner.backend.name(), tool);
        let executable = std::env::var_os("CODETRIAL_TEST_EXPECTED_EXECUTABLE").unwrap();
        assert_eq!(
            runner.program,
            PathBuf::from(executable).canonicalize().unwrap()
        );
        return;
    }

    let stubs = Stubs::new();
    let root = stubs.dir();
    let claude_login = stubs.logged_in();
    stubs.script("bwrap", "exit 1");
    stubs.script("claude", "exit 1");
    std::fs::create_dir(root.join("server")).unwrap();
    std::fs::write(root.join("server/custom.env"), "").unwrap();
    let store = root.join("codex-login");
    std::fs::DirBuilder::new()
        .mode(0o700)
        .create(&store)
        .unwrap();
    std::fs::write(store.join("auth.json"), "{}").unwrap();

    let codex = if matches!(std::env::consts::ARCH, "aarch64" | "x86_64") {
        let package = root.join("package");
        std::fs::create_dir_all(package.join("bin")).unwrap();
        stubs.raw_script("package/bin/codex.js", "exit 1");
        std::os::unix::fs::symlink(package.join("bin/codex.js"), root.join("codex")).unwrap();
        let native = package.join(format!(
            "vendor/{}-unknown-linux-musl/bin/codex",
            std::env::consts::ARCH
        ));
        std::fs::create_dir_all(native.parent().unwrap()).unwrap();
        std::fs::copy(root.join("bwrap"), &native).unwrap();
        native
    } else {
        stubs.script("codex", "exit 1");
        root.join("codex")
    };

    let name = "second_opinion::tests::shared_selects_each_tools_own_login_and_executable";
    for (tool, executable) in [("claude", root.join("claude")), ("codex", codex)] {
        let output = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", name, "--nocapture"])
            .env_clear()
            .env("PATH", root)
            .env("CLAUDE_CONFIG_DIR", &claude_login)
            .env(SELECTED, tool)
            .env("CODETRIAL_TEST_EXPECTED_EXECUTABLE", executable)
            .current_dir(root)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        assert!(String::from_utf8_lossy(&output.stdout).contains("1 passed"));
    }
}

/// A log names the runner by its tool and model.
#[test]
fn a_runner_names_its_tool_and_model() {
    let runner = Runner {
        program: PathBuf::from("/usr/bin/codex"),
        login: PathBuf::new(),
        model: "pinned-model".to_string(),
        backend: super::Backend::Codex,
        timeout: std::time::Duration::from_secs(1),
        concurrent: 1,
        running: AtomicUsize::new(0),
        document_running: AtomicUsize::new(0),
        document_features: std::sync::OnceLock::new(),
        version_check: std::sync::Mutex::new(None),
        boundary: PathBuf::new(),
    };
    assert_eq!(runner.to_string(), "tool=codex model=pinned-model");
}
