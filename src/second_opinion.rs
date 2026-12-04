//! An optional second opinion from the `claude` command-line tool: one
//! judgment, under least privilege, with Gemini still the default.
//!
//! Off unless `CODETRIAL_SECOND_OPINION` names a tool. CodeTrial holds no key
//! for any model but Gemini, and Anthropic's terms let no other program read
//! or relay a Claude login's session tokens, so the unmodified tool signs in
//! with the learner's own login itself: its own directory (`~/.claude`, or
//! `CLAUDE_CONFIG_DIR`) is bound into the boundary, where it reads and renews
//! its credentials as it always does. Each call gets only what one judgment
//! needs: no tools, no file mentions, no settings, no saved session, a clean
//! environment, a pinned model, and hard limits on time and output. What a
//! flag cannot guarantee is closed off by a process boundary, and a privilege
//! that cannot be removed makes the tool unavailable rather than accepted. So
//! Claude runs only inside `bwrap`, which shows it nothing but its own binary,
//! the system's libraries and public certificates, its own directory and an
//! empty tmpfs as its home; an organization's managed hooks still run, and
//! outside the boundary they would run with the user's access. The version is
//! read once, inside the boundary, on the first call.
//!
//! `codex` is refused: its read-only tools can still read the credential it
//! logs in with, wherever that credential is visible to it. A caller that gets
//! [`Failure`] back uses its Gemini path, or skips. `docs/providers.md` says
//! what is sent, to whom, and what the tool can still do.

use crate::child::{find_on, wait_until};
use serde_json::Value;
use std::ffi::{OsStr, OsString};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::mpsc::Receiver;
use std::time::{Duration, Instant};

/// Why a second opinion was not given. Logged by category only, never with
/// the prompt or the reply.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Failure {
    /// The tool cannot run here: refused, not installed, too old, not logged
    /// in, no model, no process boundary, a setting out of range, or the
    /// concurrent cap spent.
    Unavailable(&'static str),
    /// It outlived its time limit, or its output did not end in time, and its
    /// process group was killed.
    Timeout,
    /// It wrote more than the output limit.
    Overflow,
    /// It exited with this status; `None` when a signal ended it, its status
    /// could not be read, its reply was an error, or it did not take the
    /// whole prompt.
    Exited(Option<i32>),
    /// Its reply was not a JSON object holding every field the schema requires.
    Malformed,
}

impl Failure {
    /// The failure's kind, for a log line: never the prompt or the reply.
    pub fn category(&self) -> &'static str {
        match self {
            Self::Unavailable(why) => why,
            Self::Timeout => "timeout",
            Self::Overflow => "overflow",
            Self::Exited(_) => "exited",
            Self::Malformed => "malformed",
        }
    }
}

/// The settings that configure the runner, by name: what `AgentConfig` keeps
/// of the configuration for it.
pub const SETTINGS: [&str; 5] = [
    "CODETRIAL_SECOND_OPINION",
    "CODETRIAL_SECOND_OPINION_MODEL",
    "CODETRIAL_SECOND_OPINION_TIMEOUT_S",
    "CODETRIAL_MAX_CONCURRENT_SECOND_OPINIONS",
    "CODETRIAL_SECOND_OPINION_MAX_USD",
];

/// The process's one runner, built from the first configuration that asks for
/// it, so the cap on calls at once holds across every interview. `None` when
/// the settings leave it off or it is unavailable; either is said once, in one
/// line, when it is first asked for. A configuration reloaded later does not
/// rebuild it.
pub fn shared(settings: &std::collections::BTreeMap<String, String>) -> Option<&'static Runner> {
    static RUNNER: std::sync::OnceLock<Option<Runner>> = std::sync::OnceLock::new();
    RUNNER
        .get_or_init(|| {
            let lookup = |name: &str| settings.get(name).cloned();
            let path = std::env::var_os("PATH");
            let dir = claude_dir();
            match Runner::from_settings(&lookup, path.as_deref(), dir.as_deref().ok()) {
                Ok(None) => {
                    eprintln!("second_opinion: off");
                    None
                }
                Ok(Some(runner)) => {
                    eprintln!("second_opinion: on tool=claude model={}", runner.model);
                    Some(runner)
                }
                Err(failure) => {
                    let reason = unavailable_reason(&failure, &dir);
                    eprintln!("second_opinion: unavailable reason={reason}");
                    None
                }
            }
        })
        .as_ref()
}

/// Why the runner is unavailable, as the one line says it: a directory
/// refused before the lookup says why, not only that no login was found.
fn unavailable_reason(failure: &Failure, dir: &Result<OsString, &'static str>) -> &'static str {
    match (failure, dir) {
        (Failure::Unavailable("not logged in"), Err(why)) => why,
        _ => failure.category(),
    }
}

/// The default limit on one call's time, in seconds.
const DEFAULT_TIMEOUT_S: u64 = 30;
/// The most bytes of output one call may write.
const MAX_OUTPUT: usize = 64 * 1024;
/// The default number of calls that may run at once across interviews.
const DEFAULT_CONCURRENT: u64 = 2;
/// The default spend cap of one call, in US dollars.
const DEFAULT_MAX_USD: &str = "0.10";

/// The `claude` CLI's own directory, where it keeps its login:
/// `CLAUDE_CONFIG_DIR` when set, as the CLI reads it, else `~/.claude`; or why
/// it cannot be used. It is bound read-write, so one that holds the home or
/// the server's working directory, the checkout and `config/` included, is
/// refused; so is a location that cannot be told: `CLAUDE_CONFIG_DIR` set but
/// empty, which the CLI reads as its working directory, or
/// `CLAUDE_SECURESTORAGE_CONFIG_DIR` set, which moves the credentials
/// elsewhere. Either could sign in another account.
fn claude_dir() -> Result<OsString, &'static str> {
    claude_dir_in(&|name| std::env::var_os(name), std::env::current_dir().ok())
}

/// [`claude_dir`] for the environment `var` reads and the working directory
/// `cwd`, so the rules are tested without touching the process's own.
fn claude_dir_in(
    var: &dyn Fn(&str) -> Option<OsString>,
    cwd: Option<PathBuf>,
) -> Result<OsString, &'static str> {
    if var("CLAUDE_SECURESTORAGE_CONFIG_DIR").is_some() {
        return Err("credentials kept elsewhere");
    }
    let home = var("HOME");
    let dir = match var("CLAUDE_CONFIG_DIR") {
        Some(dir) if dir.is_empty() => return Err("empty CLAUDE_CONFIG_DIR"),
        Some(dir) => PathBuf::from(dir),
        None => Path::new(home.as_deref().ok_or("not logged in")?).join(".claude"),
    };
    let held = |inner: Option<PathBuf>| {
        inner
            .and_then(|inner| inner.canonicalize().ok())
            .zip(dir.canonicalize().ok())
            .is_some_and(|(inner, dir)| inner.starts_with(dir))
    };
    if held(home.map(PathBuf::from)) || held(cwd) {
        return Err("profile directory too broad");
    }
    Ok(dir.into_os_string())
}

/// A configured tool on the learner's own login.
pub struct Runner {
    /// The file the tool's binary resolves to, resolved once, so every call
    /// runs the binary that was checked even after an upgrade moves the link.
    program: PathBuf,
    /// The `claude` CLI's own directory, bound into the boundary as its home's
    /// `.claude`, so the tool signs in with the learner's login and keeps any
    /// token it renews.
    login: PathBuf,
    model: String,
    max_usd: String,
    timeout: Duration,
    concurrent: usize,
    /// Calls running now. One runner serves every interview of the process,
    /// so this is the cap across them.
    running: AtomicUsize,
    /// Whether the tool is a version that honors
    /// `CLAUDE_CODE_DISABLE_FILE_MENTIONS`, read on a call's blocking thread
    /// and
    /// inside the boundary, never on a room's task, with the identity of the
    /// binary it read: a binary replaced since, which could be an older
    /// version, runs no call until the server restarts. Kept once a version
    /// was read; a check that timed out or failed to start is tried again.
    recent_enough: std::sync::Mutex<Option<(BinaryId, bool)>>,
    /// `bwrap`, without which no call runs.
    boundary: PathBuf,
}

impl Runner {
    /// The runner the settings describe, `None` when it is off, or why there
    /// is none. `lookup` reads a setting by name, so the server's config and
    /// the tests use one path; `path` is the search path binaries are found on,
    /// and `claude_dir` the directory the `claude` login is kept in.
    pub fn from_settings(
        lookup: &dyn Fn(&str) -> Option<String>,
        path: Option<&OsStr>,
        claude_dir: Option<&OsStr>,
    ) -> Result<Option<Self>, Failure> {
        match lookup("CODETRIAL_SECOND_OPINION").as_deref().map(str::trim) {
            None | Some("" | "off") => return Ok(None),
            Some("claude") => {}
            Some("codex") => return Err(Failure::Unavailable("codex can read its own key")),
            Some(_) => return Err(Failure::Unavailable("unknown CODETRIAL_SECOND_OPINION")),
        }
        let find = |binary| path.and_then(|path| find_on(binary, path));
        let program = find("claude")
            .and_then(|link| link.canonicalize().ok())
            .ok_or(Failure::Unavailable("not installed"))?;
        let login = claude_dir
            .map(PathBuf::from)
            .filter(|dir| dir.join(LOGIN_FILE).is_file())
            .and_then(|dir| dir.canonicalize().ok())
            .ok_or(Failure::Unavailable("not logged in"))?;
        let model = required(lookup, "CODETRIAL_SECOND_OPINION_MODEL", "no pinned model")?;
        let boundary = find("bwrap").ok_or(Failure::Unavailable("no process boundary"))?;
        let timeout = in_range(
            lookup,
            "CODETRIAL_SECOND_OPINION_TIMEOUT_S",
            1..=120,
            DEFAULT_TIMEOUT_S,
        )?;
        let concurrent = in_range(
            lookup,
            "CODETRIAL_MAX_CONCURRENT_SECOND_OPINIONS",
            1..=16,
            DEFAULT_CONCURRENT,
        )?;
        let max_usd = match lookup("CODETRIAL_SECOND_OPINION_MAX_USD") {
            None => DEFAULT_MAX_USD.to_string(),
            Some(value) => {
                let usd = value.trim().parse::<f64>().ok();
                if !usd.is_some_and(|usd| usd.is_finite() && usd > 0.0) {
                    return Err(Failure::Unavailable("bad CODETRIAL_SECOND_OPINION_MAX_USD"));
                }
                value.trim().to_string()
            }
        };
        Ok(Some(Self {
            program,
            login,
            model,
            max_usd,
            timeout: Duration::from_secs(timeout),
            concurrent: usize::try_from(concurrent).unwrap_or(1),
            running: AtomicUsize::new(0),
            recent_enough: std::sync::Mutex::new(None),
            boundary,
        }))
    }

    /// One judgment: `prompt` on stdin, a reply that is a JSON object holding
    /// every field `schema` requires. Blocking: an async caller runs it on
    /// `tokio::task::spawn_blocking`.
    pub fn ask_blocking(&self, prompt: &str, schema: &Value) -> Result<Value, Failure> {
        let Some(_slot) = Slot::take(&self.running, self.concurrent) else {
            return Err(Failure::Unavailable("concurrent cap"));
        };

        // One deadline for the version check and the judgment, so a first call
        // holds its caller no longer than any other.
        let deadline = Instant::now() + self.timeout;

        // A call that finds a check under way falls back at once rather than
        // spend its own time waiting on another's.
        let (checked, recent_enough) = {
            let mut cached = self
                .recent_enough
                .try_lock()
                .map_err(|_| Failure::Unavailable("version check under way"))?;
            match *cached {
                Some(known) => known,
                None => {
                    let id =
                        binary_id(&self.program).ok_or(Failure::Unavailable("tool unreadable"))?;
                    let version = self.spawn(&["--version".to_string()], "", deadline)?;
                    *cached.insert((id, honors_no_file_mentions(&version)))
                }
            }
        };
        if !recent_enough {
            return Err(Failure::Unavailable("too old"));
        }
        if binary_id(&self.program) != Some(checked) {
            return Err(Failure::Unavailable("tool replaced"));
        }
        let schema_text = serde_json::to_string(schema).map_err(|_| Failure::Malformed)?;
        let args = claude_args(&self.model, &self.max_usd, &schema_text);
        let output = self.spawn(&args, prompt, deadline)?;
        claude_reply(&output).and_then(|reply| holds_required(reply, schema))
    }

    /// Runs the tool once inside the boundary with `input` on stdin, and
    /// returns its stdout. `deadline` covers writing the input, the run and
    /// reading the output; output past the limit ends the run at once.
    fn spawn(&self, args: &[String], input: &str, deadline: Instant) -> Result<Vec<u8>, Failure> {
        let mut command = Command::new(&self.boundary);
        command
            .args(boundary_args(&self.program, &self.login))
            .arg("--")
            .arg(TOOL_PATH)
            .args(args)
            .env_clear()
            .env("PATH", "/usr/bin:/bin")
            .env("HOME", WORK_DIR)
            .env("TMPDIR", WORK_DIR)
            .env("LANG", "C.UTF-8")
            .env("CLAUDE_CODE_DISABLE_FILE_MENTIONS", "1")
            .env("CLAUDE_CODE_SAFE_MODE", "1")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        #[cfg(unix)]
        std::os::unix::process::CommandExt::process_group(&mut command, 0);
        let mut child = command
            .spawn()
            .map_err(|_| Failure::Unavailable("could not start"))?;

        // Output is read and input written on threads of their own, so a tool
        // that writes before it reads cannot stall either pipe. Both pipes end
        // when the boundary's process namespace does, which takes everything
        // the tool started with it.
        let output = drain(child.stdout.take());
        let written = child.stdin.take().map(|mut stdin| {
            let input = input.as_bytes().to_vec();
            std::thread::spawn(move || stdin.write_all(&input).is_ok())
        });
        let remaining = deadline.saturating_duration_since(Instant::now());
        let Ok(bytes) = output.recv_timeout(remaining) else {
            crate::child::kill_group(&mut child);
            let _reaped = child.wait();
            return Err(Failure::Timeout);
        };
        if bytes.len() > MAX_OUTPUT {
            crate::child::kill_group(&mut child);
            let _reaped = child.wait();
            return Err(Failure::Overflow);
        }
        let Some(status) = wait_until(&mut child, deadline).map_err(|_| Failure::Exited(None))?
        else {
            return Err(Failure::Timeout);
        };
        if !status.success() {
            return Err(Failure::Exited(status.code()));
        }

        // A prompt that could not be written whole is refused. A whole write
        // shows only that the pipe took it, not that the tool read it.
        let whole = written.is_none_or(|writer| writer.join().unwrap_or(false));
        if !whole {
            return Err(Failure::Exited(None));
        }
        Ok(bytes)
    }
}

/// Reads `stdout` on its own thread, at most one byte past [`MAX_OUTPUT`], and
/// sends what it read.
fn drain(stdout: Option<std::process::ChildStdout>) -> Receiver<Vec<u8>> {
    let (sender, receiver) = std::sync::mpsc::sync_channel(1);
    std::thread::spawn(move || {
        let mut bytes = Vec::new();
        if let Some(stdout) = stdout {
            let limit = u64::try_from(MAX_OUTPUT).unwrap_or(u64::MAX) + 1;
            let _read = stdout.take(limit).read_to_end(&mut bytes);
        }
        let _sent = sender.send(bytes);
    });
    receiver
}

/// The flags that leave Claude one answer with no tools: no built-in tools, no
/// MCP servers, no settings or slash commands, and no saved session. The
/// home holds no project instruction files, and safe mode keeps the bound
/// `.claude`'s instruction file, memory, skills, agents and plugins out of the
/// call. Not `--bare`, which would read auth only from a key and
/// never the login. With no tools there is nothing for a turn to call, so it
/// answers once. `--permission-mode plan` is not used: it still allows reads
/// anywhere.
fn claude_args(model: &str, max_usd: &str, schema: &str) -> Vec<String> {
    [
        "-p",
        "--tools",
        "",
        "--strict-mcp-config",
        "--setting-sources",
        "",
        "--disable-slash-commands",
        "--no-session-persistence",
        "--max-budget-usd",
        max_usd,
        "--model",
        model,
        "--output-format",
        "json",
        "--json-schema",
        schema,
    ]
    .map(str::to_string)
    .to_vec()
}

/// System paths the tool's binary needs, read-only: libraries, the shell and
/// basic commands, public CA certificates and name resolution. Not `/usr` as a
/// whole, which holds `/usr/local`, and not `/etc/ssl`, which holds `private/`.
const SYSTEM_PATHS: &[&str] = &[
    "/lib",
    "/lib64",
    "/bin",
    "/usr/lib",
    "/usr/lib64",
    "/usr/bin",
    "/usr/share/ca-certificates",
    "/etc/ssl/certs",
    "/etc/ca-certificates.conf",
    "/etc/resolv.conf",
    "/etc/hosts",
    "/etc/nsswitch.conf",
];

/// Where the tool's binary is bound inside the boundary.
const TOOL_PATH: &str = "/opt/second-opinion/tool";
/// The first version whose `CLAUDE_CODE_DISABLE_FILE_MENTIONS` stops a file
/// named in the prompt from being read into it: the prompt carries candidate
/// text, and the tool's own directory, credentials included, is in reach.
const NO_FILE_MENTIONS_SINCE: [u64; 3] = [2, 1, 299];

/// Whether `--version` output names a version that honors
/// `CLAUDE_CODE_DISABLE_FILE_MENTIONS`: three whole numbers at or past the
/// floor. One that cannot be read so does not.
fn honors_no_file_mentions(version: &[u8]) -> bool {
    String::from_utf8_lossy(version)
        .split_whitespace()
        .next()
        .and_then(|version| {
            version
                .split('.')
                .map(|part| part.parse::<u64>().ok())
                .collect::<Option<Vec<_>>>()
        })
        .and_then(|parts| <[u64; 3]>::try_from(parts).ok())
        .is_some_and(|version| version >= NO_FILE_MENTIONS_SINCE)
}

/// What tells one binary from its replacement at the same path: its device,
/// inode, size and modification time.
type BinaryId = (u64, u64, u64, Option<std::time::SystemTime>);

/// The identity of the binary at `program`, or none when it cannot be read.
fn binary_id(program: &Path) -> Option<BinaryId> {
    let meta = std::fs::metadata(program).ok()?;
    #[cfg(unix)]
    let (dev, ino) = {
        use std::os::unix::fs::MetadataExt;
        (meta.dev(), meta.ino())
    };
    #[cfg(not(unix))]
    let (dev, ino) = (0, 0);
    Some((dev, ino, meta.len(), meta.modified().ok()))
}

/// The `claude` login's credentials file, in the CLI's own directory: there,
/// the learner is signed in.
const LOGIN_FILE: &str = ".credentials.json";

/// The tool's working directory, home and temporary directory inside the
/// boundary: a tmpfs of its own, gone with the namespace.
const WORK_DIR: &str = "/work";

/// The `bwrap` arguments that show the tool only [`SYSTEM_PATHS`], its own
/// binary at [`TOOL_PATH`], an empty tmpfs at [`WORK_DIR`] as its home, and its
/// own directory `login` as that home's `.claude`, which it may write, since it
/// renews its login there: no checkout, no rest of the real home, no
/// `config/`, no other installed version and no other host directory it could
/// write to. The network is shared, since the tool must reach its provider;
/// `bwrap` cannot narrow it to one host.
fn boundary_args(program: &Path, login: &Path) -> Vec<OsString> {
    let mut args: Vec<OsString> = [
        "--unshare-all",
        "--share-net",
        "--die-with-parent",
        "--new-session",
        "--proc",
        "/proc",
        "--dev",
        "/dev",
    ]
    .map(OsString::from)
    .to_vec();
    for path in SYSTEM_PATHS {
        args.extend(["--ro-bind-try", path, path].map(OsString::from));
    }
    args.extend([
        OsString::from("--ro-bind"),
        program.as_os_str().to_owned(),
        OsString::from(TOOL_PATH),
    ]);
    args.extend(["--tmpfs", WORK_DIR, "--chdir", WORK_DIR].map(OsString::from));
    args.extend([
        OsString::from("--bind"),
        login.as_os_str().to_owned(),
        OsString::from(format!("{WORK_DIR}/.claude")),
    ]);
    args
}

/// Claude's JSON envelope, read for its structured result: the
/// `structured_output` object when the tool gave one, else the `result` text
/// parsed as a JSON object. An error envelope is a failure.
fn claude_reply(stdout: &[u8]) -> Result<Value, Failure> {
    let envelope: Value = serde_json::from_slice(stdout).map_err(|_| Failure::Malformed)?;
    if envelope["is_error"] == true {
        return Err(Failure::Exited(None));
    }
    if envelope["structured_output"].is_object() {
        return Ok(envelope["structured_output"].clone());
    }
    envelope["result"]
        .as_str()
        .ok_or(Failure::Malformed)
        .and_then(json_object)
}

/// `reply` when it holds every field `schema` lists as required, at every
/// depth the schema describes an object, array elements included.
fn holds_required(reply: Value, schema: &Value) -> Result<Value, Failure> {
    holds(&reply, schema)
        .then_some(reply)
        .ok_or(Failure::Malformed)
}

fn holds(value: &Value, schema: &Value) -> bool {
    let required = schema["required"].as_array().map_or(&[][..], Vec::as_slice);
    let present = required.iter().all(|field| {
        field
            .as_str()
            .is_some_and(|field| value.get(field).is_some())
    });
    let nested = schema["properties"].as_object().is_none_or(|properties| {
        properties.iter().all(|(field, inner)| {
            value
                .get(field)
                .is_none_or(|inner_value| holds(inner_value, inner))
        })
    });
    let elements = value.as_array().is_none_or(|elements| {
        schema["items"].is_null()
            || elements
                .iter()
                .all(|element| holds(element, &schema["items"]))
    });
    present && nested && elements
}

/// A reply that is one JSON object, and nothing else.
fn json_object(text: &str) -> Result<Value, Failure> {
    let value: Value = serde_json::from_str(text.trim()).map_err(|_| Failure::Malformed)?;
    value.is_object().then_some(value).ok_or(Failure::Malformed)
}

/// The setting `name`, trimmed, which must be set and not blank.
fn required(
    lookup: &dyn Fn(&str) -> Option<String>,
    name: &str,
    missing: &'static str,
) -> Result<String, Failure> {
    lookup(name)
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .ok_or(Failure::Unavailable(missing))
}

/// The whole number `name` holds, `default` when it is unset, and a refusal
/// when it is set to anything outside `range`: a value is never silently
/// replaced.
fn in_range(
    lookup: &dyn Fn(&str) -> Option<String>,
    name: &str,
    range: std::ops::RangeInclusive<u64>,
    default: u64,
) -> Result<u64, Failure> {
    let Some(value) = lookup(name) else {
        return Ok(default);
    };
    value
        .trim()
        .parse::<u64>()
        .ok()
        .filter(|number| range.contains(number))
        .ok_or(Failure::Unavailable("a setting is out of range"))
}

/// One call's share of the concurrent cap, given back when it is dropped.
struct Slot<'a>(&'a AtomicUsize);

impl<'a> Slot<'a> {
    fn take(running: &'a AtomicUsize, cap: usize) -> Option<Self> {
        running
            .try_update(Ordering::AcqRel, Ordering::Acquire, |now| {
                (now < cap).then_some(now + 1)
            })
            .ok()
            .map(|_| Self(running))
    }
}

impl Drop for Slot<'_> {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::AcqRel);
    }
}

#[cfg(test)]
#[path = "../tests/unit/second_opinion.rs"]
mod tests;
