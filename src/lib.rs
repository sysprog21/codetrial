pub mod accounts;
pub mod agent;
mod child;
pub mod config;
pub mod dispatch;
mod document_reading;
pub mod gemini;
pub mod launch;
pub mod livekit;
mod peer_audio;
mod protocol;
mod quote;
pub mod recording;
pub mod runtime;
pub mod second_opinion;
mod strict_json;
pub mod tasks;
pub mod token;
pub mod web;

#[cfg(test)]
#[path = "../tests/unit/root/isolation.rs"]
mod test_isolation;

/// Lives here rather than in one of the modules because `accounts` stamps rows
/// with it and `web` stamps tokens with it, and neither should have to depend
/// on the other for a clock.
pub fn current_epoch_seconds() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

/// The same reading, in the signed type SQLite stores a timestamp in.
///
/// Every account and recording table spells a time as `INTEGER`, which rusqlite
/// binds from `i64`, so this conversion happened at eleven call sites as `as
/// i64`. An `as` cast between a wide unsigned and a signed type is the one that
/// wraps silently, and eleven of them are eleven places to check rather than
/// one. Saturating rather than wrapping, for the same reason the two clocks
/// above saturate: a clock far enough ahead to overflow this is a broken clock,
/// and a negative timestamp would read as 1969 and delete every row a sweep
/// looked at.
pub fn current_epoch_seconds_i64() -> i64 {
    i64::try_from(current_epoch_seconds()).unwrap_or(i64::MAX)
}

/// The receipt clock the evidence ledger is stamped with. One reading is taken
/// per packet at the boundary and passed down, so every entry a single event
/// produces shares it and the reducers themselves stay pure enough to replay.
/// Saturates rather than wrapping, because a clock behind the epoch is a broken
/// clock and not a reason to record a negative time.
pub fn current_epoch_millis() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis()
        .try_into()
        .unwrap_or(u64::MAX)
}

/// Epoch seconds as RFC 3339 in UTC, with a `Z`: the shape Drive accepts for
/// a permission's `expirationTime`, and the one the task session's clock
/// reports to the page.
///
/// Lives here for the same reason the clocks above do: `recording` and `tasks`
/// both format with it, and neither should depend on the other for it. Written
/// out rather than taken from `chrono`, which the crate does carry, because
/// `chrono` only parses here and the civil-from-days arithmetic is short.
pub fn rfc3339(epoch_seconds: i64) -> String {
    let days = epoch_seconds.div_euclid(86_400);
    let seconds = epoch_seconds.rem_euclid(86_400);

    // Howard Hinnant's civil_from_days, with the era shifted so that day zero
    // is 1970-01-01.
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let day_of_era = z.rem_euclid(146_097);
    let year_of_era =
        (day_of_era - day_of_era / 1_460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let year = year_of_era + era * 400;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let shifted_month = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * shifted_month + 2) / 5 + 1;
    let month = if shifted_month < 10 {
        shifted_month + 3
    } else {
        shifted_month - 9
    };
    let year = if month <= 2 { year + 1 } else { year };
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}Z",
        seconds / 3600,
        (seconds % 3600) / 60,
        seconds % 60
    )
}

/// The folder the executable itself sits in, which is where anything
/// `codetrial` writes or looks for without being told a path belongs. A
/// released binary is unpacked into a folder of its own and everything it
/// needs ends up there, whatever directory it was launched from: a
/// double-click makes the two the same, a shortcut or a terminal elsewhere
/// does not. Falls back to the working directory when the path cannot be
/// resolved, which leaves the old behaviour rather than no behaviour.
pub fn exe_dir() -> std::path::PathBuf {
    std::env::current_exe()
        .ok()
        .and_then(|path| path.parent().map(std::path::Path::to_path_buf))
        .unwrap_or_else(|| std::path::PathBuf::from("."))
}

/// Exits once standard input reaches end of file, when the process environment
/// sets `CODETRIAL_EXIT_WITH_STDIN`.
///
/// For a launcher that runs this as its child. A pipe is closed by the kernel
/// when its writer dies however it dies, so this is the one way a child learns
/// its parent is gone on every platform alike: a crashed desktop app otherwise
/// leaves this server holding its fixed port, and the next launch fails to
/// bind it. From the process environment even for a `--data-dir` launch, which
/// reads no configuration there, because this is not configuration: it is the
/// launcher describing the pipe it handed over, and it has to hold while Setup
/// serves, before any config file exists.
///
/// Returns whether it does, which is whether a program started this server as
/// its child.
pub fn exit_when_stdin_closes() -> bool {
    use std::io::Write as _;

    if !config::exit_with_stdin(std::env::var("CODETRIAL_EXIT_WITH_STDIN").ok().as_deref()) {
        return false;
    }
    std::thread::spawn(|| {
        let _ = std::io::copy(&mut std::io::stdin().lock(), &mut std::io::sink());

        // Not `eprintln!`, which panics when stderr is a pipe nobody reads any
        // more: when the parent died, it held the other end of that one too,
        // and the panic would end this thread instead of the process.
        let _ = writeln!(std::io::stderr(), "standard input closed: exiting");
        std::process::exit(0);
    });
    true
}

/// The Change keys code a launcher handed its child in
/// `CODETRIAL_CHANGE_KEYS_CODE`, or `None` when it handed none strong enough.
/// From the process environment for the same reason as
/// `exit_when_stdin_closes`: it is not configuration but what the launcher
/// handed over, and its child has no terminal to print a code of its own to.
pub fn handed_change_keys_code() -> Option<String> {
    config::change_keys_code(std::env::var("CODETRIAL_CHANGE_KEYS_CODE").ok().as_deref())
}

/// Whether the launcher said in `CODETRIAL_RESTART_AFTER_SAVE` that it restarts
/// this server once Change keys saves. From the process environment for the
/// same reason as `handed_change_keys_code`: it describes the launcher, not the
/// configuration.
pub fn handed_restart_after_save() -> bool {
    config::restart_after_save(
        std::env::var("CODETRIAL_RESTART_AFTER_SAVE")
            .ok()
            .as_deref(),
    )
}

/// Writes a new file that only its owner can read, and refuses rather than
/// replacing one: the config file Setup writes and the session key a
/// `--data-dir` launch makes both hold secrets.
///
/// `create_new`, so an existing name is reported rather than followed and
/// truncated. `is_cold_start` reached Setup by finding no config, and the
/// `is_file` it asked answers no for a symlink with nothing at the end of it:
/// without `O_EXCL` a dangling one planted there sends the credentials wherever
/// it points.
///
/// A file cut short is removed: the next launch would find it, skip Setup or
/// refuse the key, and never start again until someone deleted it by hand.
pub fn create_owner_only(path: &std::path::Path, contents: &[u8]) -> std::io::Result<()> {
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        // Otherwise the umask decides, and its usual answer is world-readable.
        // Windows has no equivalent here and inherits the folder's ACL.
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(path)?;
    std::io::Write::write_all(&mut file, contents).inspect_err(|_| {
        drop(file);
        let _ = std::fs::remove_file(path);
    })
}

/// Encode one URI component using only RFC 3986 unreserved bytes verbatim.
/// Both object paths and credential query values must escape slashes and
/// pluses.
pub(crate) fn percent_encode_component(value: &str) -> String {
    use std::fmt::Write as _;
    let mut encoded = String::with_capacity(value.len());
    for byte in value.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                encoded.push(byte as char);
            }
            _ => {
                let _ = write!(encoded, "%{byte:02X}");
            }
        }
    }
    encoded
}

/// Hash ordered byte slices without allocating a concatenated input. Evidence
/// and integrity records share this encoding because their digests persist.
pub(crate) fn sha256_hex(parts: &[&[u8]]) -> String {
    use std::fmt::Write as _;
    let mut context = ring::digest::Context::new(&ring::digest::SHA256);
    for part in parts {
        context.update(part);
    }
    let mut hex = String::with_capacity(64);
    for byte in context.finish().as_ref() {
        let _ = write!(hex, "{byte:02x}");
    }
    hex
}

/// One shared client so repeated Gemini and LiveKit RoomService calls reuse
/// connections instead of renegotiating TLS per request. `reqwest::Client` is
/// already an `Arc` internally and is meant to be reused.
///
/// The timeout is a backstop, not a policy: without it a hung peer holds an
/// OAuth request handler open forever, and a stalled RoomService call parks the
/// agent's event loop mid-interview. Callers that need a tighter bound set
/// their own, as report generation does with `REPORT_TIMEOUT`.
pub fn http_client() -> &'static reqwest::Client {
    static CLIENT: std::sync::OnceLock<reqwest::Client> = std::sync::OnceLock::new();
    CLIENT.get_or_init(|| {
        http_client_builder()
            .build()
            .expect("http client should build")
    })
}

/// [`http_client`] that hands a redirect back instead of following it, for
/// requests that carry a credential. A 307/308 replays the request body at the
/// redirect target, which for the GitHub OAuth exchange includes the client
/// secret, and a followed redirect on an API call lets another host answer
/// for the one asked.
pub(crate) fn no_redirect_http_client() -> &'static reqwest::Client {
    static CLIENT: std::sync::OnceLock<reqwest::Client> = std::sync::OnceLock::new();
    CLIENT.get_or_init(|| {
        http_client_builder()
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .expect("no-redirect http client should build")
    })
}

// Built and `expect`ed rather than `unwrap_or_default()`: that hands back a
// client with no timeout at all, quietly dropping the backstop this exists for.
pub(crate) fn http_client_builder() -> reqwest::ClientBuilder {
    bundled_roots_client_builder().timeout(std::time::Duration::from_secs(30))
}

/// The one TLS configuration for every connection this crate opens, HTTP and
/// the Gemini WebSocket alike: ring, and only the Mozilla roots compiled into
/// the binary, never the machine's certificate store.
pub(crate) fn tls_config() -> &'static std::sync::Arc<rustls::ClientConfig> {
    static CONFIG: std::sync::OnceLock<std::sync::Arc<rustls::ClientConfig>> =
        std::sync::OnceLock::new();
    CONFIG.get_or_init(|| {
        std::sync::Arc::new(
            rustls::ClientConfig::builder_with_provider(std::sync::Arc::new(ring_provider()))
                .with_safe_default_protocol_versions()
                .expect("default TLS versions should be supported")
                .with_root_certificates(rustls::RootCertStore {
                    roots: webpki_roots::TLS_SERVER_ROOTS.to_vec(),
                })
                .with_no_client_auth(),
        )
    })
}

/// A client builder on `tls_config`, with no timeout. Without it reqwest 0.13
/// fails to build a client on a host with no certificate store. Use
/// [`http_client`] unless a caller needs its own bounds.
pub fn bundled_roots_client_builder() -> reqwest::ClientBuilder {
    // reqwest takes an owned config; the clone shares the root store.
    reqwest::Client::builder().tls_backend_preconfigured(rustls::ClientConfig::clone(tls_config()))
}

/// Makes ring the process-wide rustls provider for LiveKit's transport, which
/// builds its TLS client without one. rustls otherwise picks a provider from
/// crate features, and panics once a dependency enables a second. Called at
/// startup, and again where a room is joined for hosts that skip `main`.
pub fn install_crypto_provider() {
    // An error only means a provider is already installed.
    let _ = ring_provider().install_default();
}

/// The one place the ring provider is named. rustls 0.23.48 deprecates it for
/// lacking post-quantum key exchange; ring offers none, and aws-lc would link a
/// second crypto stack beside the ring the LiveKit transport already uses, so
/// the deprecation is waived here instead of at each caller. The manifest
/// floor is 0.23.48 because an older rustls leaves this expectation unmet.
#[expect(
    deprecated,
    reason = "ring has no post-quantum support; the replacement provider is aws-lc"
)]
pub(crate) fn ring_provider() -> rustls::crypto::CryptoProvider {
    rustls::crypto::ring::default_provider()
}

#[cfg(test)]
#[path = "../tests/unit/root/lib.rs"]
mod tests;
