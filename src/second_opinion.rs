//! An optional second opinion from the Claude or Codex CLI: one
//! judgment, under least privilege, with Gemini still the default.
//!
//! Claude runs once in print mode. Codex runs an ephemeral app-server turn
//! without an execution environment. Each authenticates through its own CLI
//! inside bubblewrap. The caller can fall back to Gemini on failure.

mod codex;
mod codex_boundary;
mod codex_protocol;

use crate::child::wait_until;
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
pub const SETTINGS: [&str; 6] = [
    "CODETRIAL_SECOND_OPINION",
    "CODETRIAL_SECOND_OPINION_MODEL",
    "CODETRIAL_CODEX_HOME",
    "CODETRIAL_SECOND_OPINION_TIMEOUT_S",
    "CODETRIAL_MAX_CONCURRENT_SECOND_OPINIONS",
    "CODETRIAL_SECOND_OPINION_MAX_USD",
];

/// The process's one runner, built from the first configuration that asks for
/// it, so the cap on calls at once holds across every interview. `None` when
/// the settings leave it off or it is unavailable; either is said once, in one
/// line, when it is first asked for. A configuration reloaded later does not
/// rebuild it.
pub fn shared(
    settings: &std::collections::BTreeMap<String, String>,
    config_path: Option<&Path>,
) -> Option<&'static Runner> {
    static RUNNER: std::sync::OnceLock<Option<Runner>> = std::sync::OnceLock::new();
    RUNNER
        .get_or_init(|| {
            let lookup = |name: &str| settings.get(name).cloned();
            let path = std::env::var_os("PATH");
            let login = |tool| match tool {
                "codex" => codex_boundary::login_dir(
                    settings.get("CODETRIAL_CODEX_HOME").map(OsStr::new),
                    config_path,
                ),
                "claude" => config_path
                    .ok_or("unresolved server config")
                    .and_then(claude_dir)
                    .map(PathBuf::from),
                _ => Err("agy adapter unavailable"),
            };
            match discover(&lookup, path.as_deref(), &login) {
                Ok(None) => {
                    eprintln!("second_opinion: off");
                    None
                }
                Ok(Some(runner)) => {
                    eprintln!("second_opinion: on {runner}");
                    Some(runner)
                }
                Err(failure) => {
                    let reason = failure.category();
                    eprintln!("second_opinion: unavailable reason={reason}");
                    None
                }
            }
        })
        .as_ref()
}

/// Discover installed tools without giving them a prompt. Only a configured
/// backend with a supported sandboxed version can be selected automatically.
fn discover(
    lookup: &dyn Fn(&str) -> Option<String>,
    path: Option<&OsStr>,
    login: &dyn Fn(&'static str) -> Result<PathBuf, &'static str>,
) -> Result<Option<Runner>, Failure> {
    const TOOLS: [&str; 3] = ["claude", "codex", "agy"];
    let choice = lookup("CODETRIAL_SECOND_OPINION");
    let choice = choice.as_deref().map(str::trim).unwrap_or("");
    if matches!(choice, "" | "off") {
        return Ok(None);
    }
    let candidate = |tool| {
        let program = path
            .and_then(|path| crate::child::find_on(tool, path))
            .and_then(|p| p.canonicalize().ok())
            .ok_or(Failure::Unavailable("not installed"))?;
        if tool == "agy" {
            return Err(Failure::Unavailable("agy adapter unavailable"));
        }
        Runner::candidate(
            tool,
            program,
            lookup,
            path,
            login(tool).map_err(Failure::Unavailable)?,
        )
    };
    if choice != "auto" {
        let tool = TOOLS
            .into_iter()
            .find(|tool| *tool == choice)
            .ok_or(Failure::Unavailable("unknown CODETRIAL_SECOND_OPINION"))?;
        return candidate(tool).map(Some);
    }
    let mut eligible = None;
    let mut ambiguous = false;
    for tool in TOOLS {
        let probed = candidate(tool).and_then(|runner| {
            runner.check_version_to_discover()?;
            Ok(runner)
        });
        match probed {
            Ok(runner) => {
                eprintln!("second_opinion: auto tool={tool} eligible");
                ambiguous |= eligible.is_some();
                eligible = Some(runner);
            }
            Err(failure) => eprintln!(
                "second_opinion: auto tool={tool} reason={}",
                failure.category()
            ),
        }
    }
    if ambiguous {
        return Err(Failure::Unavailable(
            "multiple eligible CLIs; choose one explicitly",
        ));
    }
    eligible
        .map(Some)
        .ok_or(Failure::Unavailable("no eligible CLI"))
}

/// The longest discovery waits on one tool's version check.
const DISCOVERY_CHECK: Duration = Duration::from_secs(3);
/// The default limit on one call's time, in seconds.
const DEFAULT_TIMEOUT_S: u64 = 30;
/// The most bytes of output one call may write.
const MAX_OUTPUT: usize = 64 * 1024;
/// The default number of calls that may run at once across interviews.
const DEFAULT_CONCURRENT: u64 = 2;
/// The default spend cap of one call, in US dollars.
const DEFAULT_MAX_USD: &str = "0.10";

/// The CLI uses `CLAUDE_CONFIG_DIR` or defaults to `~/.claude`. Its writable
/// mount must exclude the home, the working directory and server config.
/// An empty override names the CLI's working directory. A secure-storage
/// override moves its login elsewhere. Either could sign in another account.
fn claude_dir(config_path: &Path) -> Result<OsString, &'static str> {
    claude_dir_in(
        &|name| std::env::var_os(name),
        std::env::current_dir().ok(),
        config_path,
    )
}

/// [`claude_dir`] for the environment `var` reads and the working directory
/// `cwd`, so the rules are tested without touching the process's own.
fn claude_dir_in(
    var: &dyn Fn(&str) -> Option<OsString>,
    cwd: Option<PathBuf>,
    config_path: &Path,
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
    checked_profile(
        &dir,
        home.as_deref().map(Path::new),
        cwd.as_deref(),
        config_path,
    )
    .map(PathBuf::into_os_string)
}

fn checked_profile(
    dir: &Path,
    home: Option<&Path>,
    cwd: Option<&Path>,
    config_path: &Path,
) -> Result<PathBuf, &'static str> {
    let dir = dir.canonicalize().map_err(|_| "not logged in")?;
    for protected in [home, cwd].into_iter().flatten() {
        if protected
            .canonicalize()
            .is_ok_and(|path| path.starts_with(&dir))
        {
            return Err("profile directory too broad");
        }
    }
    let config_path = std::path::absolute(config_path).map_err(|_| "unresolved server config")?;
    let config_dir = config_path
        .parent()
        .and_then(|parent| parent.canonicalize().ok())
        .ok_or("unresolved server config")?;
    let primary = config_path
        .canonicalize()
        .map_err(|_| "unresolved server config")?;
    if config_dir.starts_with(&dir) || dir.starts_with(config_dir) || primary.starts_with(&dir) {
        return Err("profile overlaps server config");
    }
    Ok(dir)
}

enum Call {
    Help,
    Document,
}

enum Backend {
    Claude { max_usd: String },
    Codex,
}

impl Backend {
    fn name(&self) -> &'static str {
        match self {
            Self::Claude { .. } => "claude",
            Self::Codex => "codex",
        }
    }
}

/// A configured tool on the learner's own login.
pub struct Runner {
    /// The file the tool's binary resolves to, resolved once, so every call
    /// runs the binary that was checked even after an upgrade moves the link.
    program: PathBuf,
    /// The writable login directory validated for this backend.
    login: PathBuf,
    model: String,
    backend: Backend,
    timeout: Duration,
    concurrent: usize,
    /// Help grades share a cap across the process. Documents use their own
    /// slot.
    running: AtomicUsize,
    document_running: AtomicUsize,
    document_features: std::sync::OnceLock<()>,
    /// The binary identity and whether its version supports this backend's
    /// isolation controls. A failed probe can be retried within a later call.
    version_check: std::sync::Mutex<Option<(BinaryId, bool)>>,
    /// `bwrap`, without which no call runs.
    boundary: PathBuf,
}

/// The tool and the model it runs, as a log line names them.
impl std::fmt::Display for Runner {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "tool={} model={}", self.backend.name(), self.model)
    }
}

impl Runner {
    fn candidate(
        tool: &str,
        program: PathBuf,
        lookup: &dyn Fn(&str) -> Option<String>,
        path: Option<&OsStr>,
        login_dir: PathBuf,
    ) -> Result<Self, Failure> {
        let program = if tool == "codex" {
            codex::native_binary(program, std::env::consts::ARCH)?
        } else {
            program
        };
        let credential = if tool == "codex" {
            "auth.json"
        } else {
            LOGIN_FILE
        };
        if !login_dir.join(credential).is_file() {
            return Err(Failure::Unavailable("not logged in"));
        }
        let login = login_dir
            .canonicalize()
            .map_err(|_| Failure::Unavailable("not logged in"))?;
        let model = required(lookup, "CODETRIAL_SECOND_OPINION_MODEL", "no pinned model")?;
        let boundary = path
            .and_then(|path| crate::child::find_on("bwrap", path))
            .ok_or(Failure::Unavailable("no process boundary"))?;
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
        let budget = lookup("CODETRIAL_SECOND_OPINION_MAX_USD");
        let backend = if tool == "codex" {
            if budget.is_some() {
                return Err(Failure::Unavailable("codex has no dollar cap"));
            }
            Backend::Codex
        } else {
            let max_usd = match budget {
                None => DEFAULT_MAX_USD.to_string(),
                Some(value) => {
                    let usd = value.trim().parse::<f64>().ok();
                    if !usd.is_some_and(|usd| usd.is_finite() && usd > 0.0) {
                        return Err(Failure::Unavailable("bad CODETRIAL_SECOND_OPINION_MAX_USD"));
                    }
                    value.trim().to_string()
                }
            };
            Backend::Claude { max_usd }
        };
        Ok(Self {
            program,
            login,
            model,
            backend,
            timeout: Duration::from_secs(timeout),
            concurrent: usize::try_from(concurrent).unwrap_or(1),
            running: AtomicUsize::new(0),
            document_running: AtomicUsize::new(0),
            document_features: std::sync::OnceLock::new(),
            version_check: std::sync::Mutex::new(None),
            boundary,
        })
    }

    /// One judgment: `prompt` on stdin, a reply that is a JSON object holding
    /// every field `schema` requires. Blocking: an async caller runs it on
    /// `tokio::task::spawn_blocking`.
    pub fn ask_blocking(&self, prompt: &str, schema: &Value) -> Result<Value, Failure> {
        let Some(_slot) = Slot::take(&self.running, self.concurrent) else {
            return Err(Failure::Unavailable("concurrent cap"));
        };

        self.judgment(prompt, schema, Call::Help)
    }

    pub(crate) fn accepts_help_grade(&self) -> bool {
        matches!(self.backend, Backend::Claude { .. })
    }

    pub(crate) fn ask_document_blocking(
        &self,
        prompt: &str,
        schema: &Value,
    ) -> Result<Value, Failure> {
        // A document that started before a room cannot take a help-grade slot.
        let Some(_slot) = Slot::take(&self.document_running, 1) else {
            return Err(Failure::Unavailable("document concurrent cap"));
        };
        self.judgment(prompt, schema, Call::Document)
    }

    fn judgment(&self, prompt: &str, schema: &Value, call: Call) -> Result<Value, Failure> {
        // One deadline for the version check and the judgment, so a first call
        // holds its caller no longer than any other.
        let deadline = Instant::now() + self.timeout;

        self.check_version(deadline)?;
        match &self.backend {
            Backend::Claude { max_usd } => {
                let schema_text = serde_json::to_string(schema).map_err(|_| Failure::Malformed)?;
                let args = claude_args(&self.model, max_usd, &schema_text);
                holds_required(claude_reply(&self.spawn(&args, prompt, deadline)?)?, schema)
            }
            Backend::Codex => {
                let mut command = self.command()?;
                codex::configure(&mut command);
                if matches!(call, Call::Document) {
                    if self.document_features.get().is_none() {
                        let mut probe = self.command()?;
                        codex::configure_document_probe(&mut probe);
                        codex::document_features(&Self::spawn_configured(probe, "", deadline)?)?;
                        self.check_version(deadline)?;
                        self.document_features.get_or_init(|| ());
                    }
                    codex::document_options(&mut command);
                }
                codex_protocol::judgment(command, &self.model, prompt, schema, deadline)
            }
        }
    }

    /// The version check discovery makes of each installed tool: within the
    /// call time limit, and never longer than `DISCOVERY_CHECK`, so a slow
    /// tool does not hold up the choice among the others.
    fn check_version_to_discover(&self) -> Result<(), Failure> {
        self.check_version(Instant::now() + self.timeout.min(DISCOVERY_CHECK))
    }

    fn check_version(&self, deadline: Instant) -> Result<(), Failure> {
        // A call that finds a check under way falls back at once rather than
        // spend its own time waiting on another's. A poisoned lock is
        // recovered: the cached answer is written whole, in one assignment.
        let (checked, supported) = {
            let mut cached = match self.version_check.try_lock() {
                Ok(cached) => cached,
                Err(std::sync::TryLockError::Poisoned(poisoned)) => poisoned.into_inner(),
                Err(std::sync::TryLockError::WouldBlock) => {
                    return Err(Failure::Unavailable("version check under way"));
                }
            };
            match *cached {
                Some(known) => known,
                None => {
                    let id =
                        binary_id(&self.program).ok_or(Failure::Unavailable("tool unreadable"))?;
                    let version = self.spawn(&["--version".to_string()], "", deadline)?;
                    let supported = match self.backend {
                        Backend::Claude { .. } => honors_no_file_mentions(&version),
                        Backend::Codex => codex::supported_version(&version),
                    };
                    *cached.insert((id, supported))
                }
            }
        };
        if !supported {
            return Err(Failure::Unavailable(match self.backend {
                Backend::Claude { .. } => "too old",
                Backend::Codex => "unsupported codex version",
            }));
        }
        if binary_id(&self.program) != Some(checked) {
            return Err(Failure::Unavailable("tool replaced"));
        }
        Ok(())
    }

    fn command(&self) -> Result<Command, Failure> {
        let mut command = Command::new(&self.boundary);
        command
            .args(boundary_args(&self.program))
            .env_clear()
            .env("PATH", "/usr/bin:/bin")
            .env("HOME", WORK_DIR)
            .env("TMPDIR", WORK_DIR)
            .env("LANG", "C.UTF-8");
        match &self.backend {
            Backend::Claude { .. } => {
                command
                    .arg("--bind")
                    .arg(&self.login)
                    .arg("/work/.claude")
                    .env("CLAUDE_CODE_DISABLE_FILE_MENTIONS", "1")
                    .env("CLAUDE_CODE_SAFE_MODE", "1");
            }
            Backend::Codex => {
                command
                    .args(codex_boundary::mount_args(&self.login).map_err(Failure::Unavailable)?)
                    .env("CODEX_HOME", "/work/.codex");
            }
        }
        command.arg("--").arg(TOOL_PATH);
        Ok(command)
    }

    /// Runs a single command inside the boundary under the shared deadline.
    fn spawn(&self, args: &[String], input: &str, deadline: Instant) -> Result<Vec<u8>, Failure> {
        let mut command = self.command()?;
        command.args(args);
        Self::spawn_configured(command, input, deadline)
    }

    fn spawn_configured(
        command: Command,
        input: &str,
        deadline: Instant,
    ) -> Result<Vec<u8>, Failure> {
        let mut child = spawn_piped(command)?;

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
            crate::child::kill_and_reap(&mut child);
            return Err(Failure::Timeout);
        };
        if bytes.len() > MAX_OUTPUT {
            crate::child::kill_and_reap(&mut child);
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

/// Starts `command` as the leader of its own group, with its input and output
/// piped and its errors discarded.
fn spawn_piped(mut command: Command) -> Result<std::process::Child, Failure> {
    command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(unix)]
    std::os::unix::process::CommandExt::process_group(&mut command, 0);
    command
        .spawn()
        .map_err(|_| Failure::Unavailable("could not start"))
}

/// One byte past [`MAX_OUTPUT`], so a read that reaches it shows the tool
/// wrote too much.
fn output_read_limit() -> u64 {
    u64::try_from(MAX_OUTPUT)
        .unwrap_or(u64::MAX)
        .saturating_add(1)
}

/// Reads `stdout` on its own thread, at most one byte past [`MAX_OUTPUT`], and
/// sends what it read.
fn drain(stdout: Option<std::process::ChildStdout>) -> Receiver<Vec<u8>> {
    let (sender, receiver) = std::sync::mpsc::sync_channel(1);
    std::thread::spawn(move || {
        let mut bytes = Vec::new();
        if let Some(stdout) = stdout {
            let _read = stdout.take(output_read_limit()).read_to_end(&mut bytes);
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
/// binary at [`TOOL_PATH`] and an empty tmpfs at [`WORK_DIR`] as its home: no
/// checkout, no rest of the real home, no
/// `config/`, no other installed version and no other host directory it could
/// write to. The network is shared, since the tool must reach its provider;
/// `bwrap` cannot narrow it to one host.
fn boundary_args(program: &Path) -> Vec<OsString> {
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
    args
}

/// Claude's JSON envelope, read for its structured result: the
/// `structured_output` object when the tool gave one, else the `result` text
/// parsed as a JSON object. An error envelope is a failure.
fn claude_reply(stdout: &[u8]) -> Result<Value, Failure> {
    let envelope = crate::strict_json::value(stdout).map_err(|_| Failure::Malformed)?;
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
    let value = crate::strict_json::value(text.as_bytes()).map_err(|_| Failure::Malformed)?;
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
#[path = "../tests/unit/second_opinion/mod.rs"]
mod tests;
