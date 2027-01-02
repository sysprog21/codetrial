//! The `tests` module of `src/web/setup_edit.rs`, which declares this file by
//! path.

use super::*;
use std::path::PathBuf;
use std::sync::Arc;

use futures_util::StreamExt;

use crate::config::{PRIMARY_PROVIDER_ID, Provider, ProviderPool};

const NEW_KEY: &str = "new-key";
const NEW_SECRET: &str = "new-secret";

use crate::scratch::Scratch;

/// Writes the config file of a launch into `dir`.
fn config_file(dir: &Path, contents: &str) -> PathBuf {
    let path = dir.join("codetrial.env.local");
    std::fs::write(&path, contents).unwrap();
    path
}

/// The file at `path` as a launch reads it.
fn read(path: &Path) -> ConfigFile {
    ConfigFile::read(path.to_path_buf()).unwrap()
}

#[test]
fn merging_rewrites_only_the_replaced_keys() {
    let contents = "\u{feff}# keep this\r\n LIVEKIT_API_KEY = 'old'\r\nSESSION_SECRET=keep\r\n\
                    #LIVEKIT_API_KEY=commented\r\nLIVEKIT_API_KEY=duplicate\r\nGOOGLE_API_KEYS=a,b\r\n";
    let merged = merge(
        contents,
        &[
            ("LIVEKIT_API_KEY", "new"),
            ("GOOGLE_API_KEY", "google"),
            ("GOOGLE_API_KEYS", ""),
        ],
    );
    assert_eq!(
        merged,
        "\u{feff}# keep this\r\nLIVEKIT_API_KEY=new\r\nSESSION_SECRET=keep\r\n\
         #LIVEKIT_API_KEY=commented\r\nLIVEKIT_API_KEY=new\r\nGOOGLE_API_KEYS=\r\nGOOGLE_API_KEY=google\r\n"
    );

    // Read back the way a launch reads it: the new key replaces the list.
    let mut values = BTreeMap::new();
    crate::config::apply_config_file(&mut values, crate::config::parse_config(&merged).unwrap());
    assert_eq!(crate::config::google_api_keys(&values).unwrap(), ["google"]);

    // An unterminated last line is ended before an appended one, an empty file
    // gets no blank line ahead of its first, and a blank replacement for a key
    // the file does not set adds nothing.
    assert_eq!(
        merge("", &[("LIVEKIT_API_KEY", "new")]),
        "LIVEKIT_API_KEY=new\n"
    );
    assert_eq!(
        merge(
            "LIVEKIT_URL=wss://old.example",
            &[("GOOGLE_API_KEY", "google"), ("GOOGLE_API_KEYS", "")]
        ),
        "LIVEKIT_URL=wss://old.example\nGOOGLE_API_KEY=google\n"
    );
}

/// A config copied from a shell may say `export KEY=value`, which launch reads
/// as KEY. Setup has to match it the same way, or a new key is appended beside
/// the old one and the old one keeps winning after a restart.
#[test]
fn merging_replaces_a_key_the_file_exports() {
    let merged = merge(
        "export GOOGLE_API_KEYS=old1,old2\nexport LIVEKIT_API_KEY=old\n",
        &[
            ("GOOGLE_API_KEY", "google"),
            ("GOOGLE_API_KEYS", ""),
            ("LIVEKIT_API_KEY", "new"),
        ],
    );
    let mut values = BTreeMap::new();
    crate::config::apply_config_file(&mut values, crate::config::parse_config(&merged).unwrap());
    assert_eq!(crate::config::google_api_keys(&values).unwrap(), ["google"]);
    assert_eq!(values["LIVEKIT_API_KEY"], "new");
    assert_eq!(merged.matches("LIVEKIT_API_KEY").count(), 1, "{merged}");
    // A file a shell also sources keeps the export on the line Setup rewrites.
    assert!(merged.contains("export LIVEKIT_API_KEY=new\n"), "{merged}");
}

/// A shell takes any blanks after `export`, so a tab names the same key as a
/// space does; a word that merely starts with it names a key of its own.
#[test]
fn a_tab_after_export_names_the_same_key() {
    let merged = merge(
        "export\tLIVEKIT_API_KEY=old\nexporter=kept\n",
        &[("LIVEKIT_API_KEY", "new")],
    );
    assert_eq!(merged, "export LIVEKIT_API_KEY=new\nexporter=kept\n");
    let parsed =
        crate::config::parse_config("export\tLIVEKIT_API_KEY=new\nexporter=kept\n").unwrap();
    let keys: Vec<_> = parsed.iter().map(|(key, _)| key.as_str()).collect();
    assert_eq!(keys, ["LIVEKIT_API_KEY", "exporter"]);
}

#[test]
fn only_a_loopback_launch_with_a_code_and_without_a_proxy_may_change_keys() {
    let scratch = Scratch::dir("setup-edit");
    let path = config_file(&scratch, "LIVEKIT_API_KEY=old\n");
    let context = |path: &Path, bound: &str, standalone: bool, hops| {
        SetupContext::new(
            read(path),
            BTreeMap::new(),
            bound.parse().unwrap(),
            standalone.then(|| "code".to_string()),
            AfterSave::Operator,
            hops,
        )
    };
    assert!(context(&path, "127.0.0.1:3000", true, 0).is_some());
    assert!(context(&path, "[::1]:3000", true, 0).is_some());
    for (bound, standalone, hops) in [
        ("0.0.0.0:3000", true, 0),
        ("127.0.0.1:3000", false, 0),
        ("127.0.0.1:3000", true, 1),
    ] {
        assert!(
            context(&path, bound, standalone, hops).is_none(),
            "{bound} {standalone} {hops}"
        );
    }
    #[cfg(unix)]
    {
        let link = scratch.join("link.env");
        std::os::unix::fs::symlink(&path, &link).unwrap();
        assert!(context(&link, "127.0.0.1:3000", true, 0).is_none());
    }
}

/// The file can be replaced between the read that configures the server and the
/// end of startup. The server runs on what it read, so the replacement is a
/// change that waits for a restart.
#[tokio::test]
async fn a_config_replaced_during_startup_waits_for_a_restart() {
    for replaced in [false, true] {
        let scratch = Scratch::dir("setup-edit");
        let written = |key: &str| {
            format!(
                "LIVEKIT_URL=wss://primary.example\nLIVEKIT_API_KEY={key}\n\
                 LIVEKIT_API_SECRET=secret\n"
            )
        };
        let path = scratch.join("codetrial.env.local");
        std::fs::write(&path, written("running")).unwrap();
        let options = crate::launch::CliOptions {
            data_dir: Some(scratch.to_path_buf()),
            ..Default::default()
        };
        let (values, config_file) = crate::launch::load_values(&options).unwrap();
        let prepared = crate::launch::prepare(&values, &options).unwrap();
        if replaced {
            std::fs::write(&path, written("replacement")).unwrap();
        }
        let (_, setup) = crate::launch::finish(
            prepared.config,
            &values,
            &options,
            config_file,
            "127.0.0.1:3000".parse().unwrap(),
            crate::launch::LaunchedBy::Parent(Some("code".to_string())),
        )
        .unwrap();
        let summary = setup.expect("Change keys is offered").summary().await;
        assert_eq!(summary["restartPending"], replaced);
    }
}

/// A LiveKit project that takes `NEW_KEY` and `NEW_SECRET` and nothing else,
/// checked through the crate's own verifier.
async fn livekit() -> (String, tokio::task::JoinHandle<()>) {
    livekit_calling(|| {}).await
}

/// `livekit`, running `meanwhile` while a probe waits for its answer.
async fn livekit_calling(
    meanwhile: impl Fn() + Clone + Send + Sync + 'static,
) -> (String, tokio::task::JoinHandle<()>) {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("ws://{}", listener.local_addr().unwrap());
    let router = axum::Router::new().route(
        "/twirp/livekit.RoomService/ListRooms",
        axum::routing::post(move |headers: HeaderMap| async move {
            meanwhile();
            let token = headers
                .get(header::AUTHORIZATION)
                .and_then(|value| value.to_str().ok())
                .and_then(|value| value.strip_prefix("Bearer "))
                .unwrap_or("");
            let accepted = crate::token::livekit_token_issuer(token).as_deref() == Some(NEW_KEY)
                && token.rsplit_once('.').is_some_and(|(input, signature)| {
                    crate::token::verify_hs256(NEW_SECRET, input, signature)
                });
            if accepted {
                (StatusCode::OK, "{\"rooms\":[]}")
            } else {
                (StatusCode::UNAUTHORIZED, "invalid api key")
            }
        }),
    );
    let task = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    (url, task)
}

/// Starts no interviewer and is never running one.
struct Idle;

impl RoomDispatcher for Idle {
    fn is_idle(&self) -> bool {
        true
    }

    fn supports_guest_admission(&self) -> bool {
        true
    }

    fn ensure_agent(
        &self,
        _: &str,
        _: &Provider,
        _: super::super::AgentJob,
    ) -> Result<(), super::super::DispatchRefusal> {
        Ok(())
    }

    fn ensure_guest_agent(
        &self,
        _: &str,
        _: &Provider,
        _: &str,
    ) -> Result<(), super::super::DispatchRefusal> {
        Ok(())
    }
}

struct Server {
    scratch: Scratch,
    path: PathBuf,
    contents: String,
    base: String,
    code: String,
    client: reqwest::Client,
    task: tokio::task::JoinHandle<()>,
}

impl Server {
    /// A running server whose config names the LiveKit project at `livekit`
    /// with keys that project refuses, so a save has to bring the new pair.
    async fn start(livekit: &str, dispatcher: Option<Arc<dyn RoomDispatcher>>) -> Self {
        Self::start_after(livekit, dispatcher, AfterSave::Operator).await
    }

    async fn start_after(
        livekit: &str,
        dispatcher: Option<Arc<dyn RoomDispatcher>>,
        after_save: AfterSave,
    ) -> Self {
        let scratch = Scratch::dir("setup-edit");
        let contents = format!(
            "# keep this\nLIVEKIT_URL={livekit}\nLIVEKIT_API_KEY=old-key\n\
             LIVEKIT_API_SECRET=old-secret\nSESSION_SECRET=keep-session\n"
        );
        let path = config_file(&scratch, &contents);
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let bound = listener.local_addr().unwrap();
        let values = crate::config::parse_config(&contents)
            .unwrap()
            .into_iter()
            .collect();
        let context = SetupContext::new(
            read(&path),
            values,
            bound,
            Some("code".to_string()),
            after_save,
            0,
        )
        .unwrap();
        let code = context.code().to_string();
        let config = super::super::WebServerConfig {
            guest_mode_enabled: true,
            pool: ProviderPool {
                providers: vec![Provider {
                    id: PRIMARY_PROVIDER_ID.to_string(),
                    url: livekit.to_string(),
                    api_key: "old-key".to_string(),
                    api_secret: "old-secret".to_string(),
                    google_api_keys: Vec::new(),
                }],
            },
            ..crate::web::tests::web_config()
        };
        let service = super::super::web_router(config, dispatcher, None, Some(Arc::new(context)))
            .into_make_service_with_connect_info::<SocketAddr>();
        let task = tokio::spawn(async move { axum::serve(listener, service).await.unwrap() });
        Self {
            scratch,
            path,
            contents,
            base: format!("http://{bound}"),
            code,
            client: crate::bundled_roots_client_builder()
                .no_proxy()
                .build()
                .unwrap(),
            task,
        }
    }

    async fn save(&self, body: Value) -> (StatusCode, Value) {
        let response = self
            .client
            .post(format!("{}/api/setup", self.base))
            .json(&body)
            .send()
            .await
            .unwrap();
        (response.status(), response.json().await.unwrap())
    }

    async fn summary(&self) -> Value {
        self.client
            .get(format!("{}/api/setup", self.base))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap()
    }

    /// The config as it was, and nothing left beside it.
    fn unchanged(&self) {
        assert_eq!(std::fs::read_to_string(&self.path).unwrap(), self.contents);
        assert_eq!(std::fs::read_dir(&*self.scratch).unwrap().count(), 1);
    }
}

impl Drop for Server {
    fn drop(&mut self) {
        self.task.abort();
    }
}

#[tokio::test]
async fn change_keys_answers_only_its_loopback_host_and_code() {
    use base64::{Engine as _, engine::general_purpose::STANDARD};
    use sha2::Digest as _;

    let (livekit, _livekit) = livekit().await;
    let server = Server::start(&livekit, None).await;
    for (method, path) in [
        (reqwest::Method::GET, "/setup"),
        (reqwest::Method::GET, "/api/setup"),
        (reqwest::Method::POST, "/api/setup"),
    ] {
        let status = server
            .client
            .request(method, format!("{}{path}", server.base))
            .header(header::HOST, "rebound.example")
            .json(&json!({ "code": server.code }))
            .send()
            .await
            .unwrap()
            .status();
        assert_eq!(status, StatusCode::FORBIDDEN, "{path}");
    }

    let summary = server.summary().await;
    assert_eq!(
        summary,
        json!({
            "configured": true,
            "livekitEndpoint": livekit,
            "googleApiKey": false,
            "restartPending": false,
            "appRestarts": false,
        })
    );
    for body in [
        json!({ "livekitApiKey": NEW_KEY, "livekitApiSecret": NEW_SECRET }),
        json!({ "code": "wrong", "livekitApiKey": NEW_KEY, "livekitApiSecret": NEW_SECRET }),
    ] {
        assert_eq!(server.save(body).await.0, StatusCode::FORBIDDEN);
    }
    server.unchanged();

    // The page's own script and style are all its policy lets run.
    let page = server
        .client
        .get(format!("{}/setup", server.base))
        .send()
        .await
        .unwrap();
    let policy = page.headers()[header::CONTENT_SECURITY_POLICY]
        .to_str()
        .unwrap()
        .to_string();
    let page = page.text().await.unwrap();
    for tag in ["script", "style"] {
        let (_, rest) = page.split_once(&format!("<{tag}>")).unwrap();
        let (inline, _) = rest.split_once(&format!("</{tag}>")).unwrap();
        let allowed = format!(
            "{tag}-src 'sha256-{}'",
            STANDARD.encode(sha2::Sha256::digest(inline.as_bytes()))
        );
        assert!(
            policy.split("; ").any(|directive| directive == allowed),
            "{policy}"
        );
    }
    assert!(!policy.contains("unsafe-inline"), "{policy}");
}

#[tokio::test]
async fn a_save_writes_only_the_new_keys_and_this_process_keeps_the_old_ones() {
    let (livekit, _livekit) = livekit().await;
    let server = Server::start(&livekit, Some(Arc::new(Idle))).await;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&server.path, std::fs::Permissions::from_mode(0o644)).unwrap();
    }

    let (status, body) = server
        .save(json!({
            "code": server.code,
            "livekitUrl": "",
            "livekitApiKey": NEW_KEY,
            "livekitApiSecret": NEW_SECRET,
        }))
        .await;
    assert_eq!(
        (status, body),
        (
            StatusCode::OK,
            json!({ "saved": true, "appRestarts": false })
        )
    );
    assert_eq!(
        std::fs::read_to_string(&server.path).unwrap(),
        format!(
            "# keep this\nLIVEKIT_URL={livekit}\nLIVEKIT_API_KEY={NEW_KEY}\n\
             LIVEKIT_API_SECRET={NEW_SECRET}\nSESSION_SECRET=keep-session\n"
        )
    );
    assert_eq!(std::fs::read_dir(&*server.scratch).unwrap().count(), 1);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = std::fs::metadata(&server.path)
            .unwrap()
            .permissions()
            .mode();
        assert_eq!(mode & 0o777, 0o600);
    }

    // Saved for the next start, not for this one: the page says a restart is
    // due, a second save waits for it, and tokens still name the old key.
    assert_eq!(server.summary().await["restartPending"], true);
    let (status, _) = server
        .save(json!({ "code": server.code, "livekitApiKey": "another-key" }))
        .await;
    assert_eq!(status, StatusCode::CONFLICT);
    let token: Value = server
        .client
        .post(format!("{}/api/token", server.base))
        .json(&json!({}))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(
        crate::token::livekit_token_issuer(token["token"].as_str().unwrap()).as_deref(),
        Some("old-key")
    );
}

#[tokio::test]
async fn a_save_with_nothing_to_change_or_keys_that_fail_leaves_the_file() {
    let (livekit, _livekit) = livekit().await;
    let server = Server::start(&livekit, None).await;
    for body in [
        json!({ "code": server.code, "livekitUrl": " ", "googleApiKey": "" }),
        json!({ "code": server.code, "livekitApiKey": "old-key" }),
        json!({ "code": server.code, "livekitApiKey": NEW_KEY, "livekitApiSecret": "wrong" }),
        json!({ "code": server.code, "livekitApiKey": "key\nSESSION_SECRET=injected" }),
    ] {
        let (status, error) = server.save(body).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{error}");
    }
    server.unchanged();
    assert_eq!(server.summary().await["restartPending"], false);
}

/// Says nothing about whether an interview is running, so it keeps the
/// trait's answer.
struct Unknown;

impl RoomDispatcher for Unknown {
    fn ensure_agent(
        &self,
        _: &str,
        _: &Provider,
        _: super::super::AgentJob,
    ) -> Result<(), super::super::DispatchRefusal> {
        Ok(())
    }
}

/// A file that cannot be read has not been seen to change. Restarting, which a
/// changed one asks for, would only fail on the same file.
#[cfg(unix)]
#[tokio::test]
async fn a_config_that_cannot_be_read_is_not_called_changed() {
    use std::os::unix::fs::PermissionsExt;

    let (livekit, _livekit) = livekit().await;
    let server = Server::start(&livekit, Some(Arc::new(Idle))).await;
    std::fs::set_permissions(&server.path, std::fs::Permissions::from_mode(0o000)).unwrap();

    // Root reads a file whatever its mode, so there is nothing to refuse.
    if std::fs::read(&server.path).is_ok() {
        return;
    }
    let (status, body) = server
        .save(json!({ "code": server.code, "livekitApiKey": NEW_KEY }))
        .await;
    assert_eq!(status, StatusCode::INTERNAL_SERVER_ERROR);
    let error = body["error"].as_str().unwrap();
    assert!(error.starts_with("could not read "), "{error}");
}

/// A config removed since launch is not what this launch read, so the save is
/// refused as changed, the way an edited one is, rather than as unreadable.
#[tokio::test]
async fn a_config_removed_since_launch_is_called_changed() {
    let (livekit, _livekit) = livekit().await;
    let server = Server::start(&livekit, Some(Arc::new(Idle))).await;
    std::fs::remove_file(&server.path).unwrap();
    let (status, body) = server
        .save(json!({ "code": server.code, "livekitApiKey": NEW_KEY }))
        .await;
    assert_eq!(status, StatusCode::CONFLICT, "{body}");
}

/// A save waits until no interview is running, and a dispatcher that cannot
/// tell is taken to have one. `LocalDispatcher` can, and how it counts its
/// rooms is tested in `tests/unit/dispatch/mod.rs`.
#[tokio::test]
async fn a_dispatcher_that_cannot_rule_out_an_interview_refuses_the_save() {
    let (livekit, _livekit) = livekit().await;
    let server = Server::start(&livekit, Some(Arc::new(Unknown))).await;
    let (status, _) = server
        .save(json!({
            "code": server.code,
            "livekitApiKey": NEW_KEY,
            "livekitApiSecret": NEW_SECRET,
        }))
        .await;
    assert_eq!(status, StatusCode::CONFLICT);
    server.unchanged();
}

/// The file is compared again once the keys are checked, which can take
/// seconds, so an edit saved meanwhile is kept and the save refused.
#[tokio::test]
async fn an_edit_saved_while_the_keys_are_checked_is_kept() {
    let config = Arc::new(std::sync::OnceLock::<PathBuf>::new());
    let (livekit, _livekit) = livekit_calling({
        let config = Arc::clone(&config);
        move || {
            if let Some(path) = config.get() {
                let contents = std::fs::read_to_string(path).unwrap();
                std::fs::write(path, contents.replace("keep-session", "edited-session")).unwrap();
            }
        }
    })
    .await;
    let server = Server::start(&livekit, Some(Arc::new(Idle))).await;
    config.set(server.path.clone()).unwrap();
    let (status, error) = server
        .save(json!({
            "code": server.code,
            "livekitApiKey": NEW_KEY,
            "livekitApiSecret": NEW_SECRET,
        }))
        .await;
    assert_eq!(status, StatusCode::CONFLICT, "{error}");
    assert_eq!(
        std::fs::read_to_string(&server.path).unwrap(),
        server.contents.replace("keep-session", "edited-session")
    );
    assert_eq!(std::fs::read_dir(&*server.scratch).unwrap().count(), 1);
}

/// A runtime with one blocking thread, so a test that holds that thread can
/// see which work needs it.
fn one_blocking_thread() -> tokio::runtime::Runtime {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .max_blocking_threads(1)
        .build()
        .unwrap()
}

/// Holds the blocking thread until the sender is used or dropped.
fn hold_blocking_thread() -> std::sync::mpsc::Sender<()> {
    let (release, held) = std::sync::mpsc::channel();
    drop(tokio::task::spawn_blocking(move || held.recv()));
    release
}

/// A LiveKit project whose first probe holds the blocking thread, and where
/// the sender that releases it is left.
async fn livekit_holding_the_blocking_thread() -> (
    String,
    tokio::task::JoinHandle<()>,
    Arc<std::sync::OnceLock<std::sync::mpsc::Sender<()>>>,
) {
    let release = Arc::new(std::sync::OnceLock::new());
    let held = Arc::clone(&release);
    let (url, task) = livekit_calling(move || {
        held.get_or_init(hold_blocking_thread);
    })
    .await;
    (url, task, release)
}

const STILL_WAITING: std::time::Duration = std::time::Duration::from_millis(300);

/// A slow disk holds a blocking thread, not the worker that serves everyone
/// else, for the reads and for the write.
#[test]
fn the_config_file_is_read_and_written_on_the_blocking_pool() {
    one_blocking_thread().block_on(async {
        let (livekit, _livekit, held) = livekit_holding_the_blocking_thread().await;
        let server = Server::start(&livekit, Some(Arc::new(Idle))).await;

        let release = hold_blocking_thread();
        let mut summary = std::pin::pin!(server.summary());
        assert!(
            tokio::time::timeout(STILL_WAITING, &mut summary)
                .await
                .is_err(),
            "the summary read the file on the async worker"
        );
        release.send(()).unwrap();
        assert_eq!(summary.await["restartPending"], false);

        let mut save = std::pin::pin!(server.save(json!({
            "code": server.code,
            "livekitApiKey": NEW_KEY,
            "livekitApiSecret": NEW_SECRET,
        })));
        assert!(
            tokio::time::timeout(STILL_WAITING, &mut save)
                .await
                .is_err(),
            "the save wrote the file on the async worker"
        );
        server.unchanged();
        held.get().unwrap().send(()).unwrap();
        assert_eq!(save.await.0, StatusCode::OK);
        assert!(
            std::fs::read_to_string(&server.path)
                .unwrap()
                .contains(NEW_KEY)
        );
    });
}

/// What a launcher's child saves with, on a config in `dir` that names the
/// LiveKit project at `livekit`, and where that config is.
fn launchers_child(livekit: &str, dir: &Path) -> (PathBuf, SetupContext) {
    let contents = format!("LIVEKIT_URL={livekit}\n");
    let path = config_file(dir, &contents);
    let values = crate::config::parse_config(&contents)
        .unwrap()
        .into_iter()
        .collect();
    let context = SetupContext::new(
        read(&path),
        values,
        "127.0.0.1:3000".parse().unwrap(),
        Some("code".to_string()),
        AfterSave::Launcher,
        0,
    )
    .unwrap();
    (path, context)
}

/// A client that hangs up drops its request, not the write already handed to
/// the blocking pool, so the next save waits for that write. Nor does it drop
/// the restart onto the keys written: a launcher's child would otherwise go on
/// admitting interviews on the old ones, with nobody told to restart it.
#[test]
fn an_abandoned_save_keeps_its_turn_until_the_file_is_written() {
    one_blocking_thread().block_on(async {
        let (livekit, _livekit, held) = livekit_holding_the_blocking_thread().await;
        let scratch = Scratch::dir("setup-edit");
        let (path, context) = launchers_child(&livekit, &scratch);
        let admission = Arc::new(Closable::default());
        let dispatcher = Arc::clone(&admission) as Arc<dyn RoomDispatcher>;
        let submission = json!({
            "code": "code",
            "livekitApiKey": NEW_KEY,
            "livekitApiSecret": NEW_SECRET,
        });

        // The comparison after the probe is let through and the thread held
        // again behind it, so the save is abandoned at its write.
        let mut save = Box::pin(context.save(&submission, Some(&dispatcher)));
        assert!(
            tokio::time::timeout(STILL_WAITING, &mut save)
                .await
                .is_err()
        );
        let release = hold_blocking_thread();
        held.get().unwrap().send(()).unwrap();
        assert!(
            tokio::time::timeout(STILL_WAITING, &mut save)
                .await
                .is_err()
        );
        drop(save);
        assert!(context.saving.try_lock().is_err(), "the write is pending");

        // Waited for without an await, so no spawned task gets to run:
        // admission has to be closed by the write's own turn, not by a task
        // that a start on the old keys can get in ahead of.
        release.send(()).unwrap();
        let began = std::time::Instant::now();
        while context.saving.try_lock().is_err() {
            assert!(began.elapsed() < std::time::Duration::from_secs(10));
            std::thread::sleep(std::time::Duration::from_millis(5));
        }
        assert!(admission.closed.load(std::sync::atomic::Ordering::SeqCst));
        assert!(std::fs::read_to_string(&path).unwrap().contains(NEW_KEY));
        assert_eq!(context.summary().await["appRestarts"], true);
        assert_eq!(admission.asked_after_the_drain().await, 2);
    });
}

/// Running nothing until told otherwise, and remembering whether admission
/// was closed.
#[derive(Default)]
struct Closable {
    busy: std::sync::atomic::AtomicBool,
    closed: std::sync::atomic::AtomicBool,
    /// Whether it was closed for a restart, which a start is refused with its
    /// own words for.
    restarting: std::sync::atomic::AtomicBool,
    /// How many times it was asked whether anything is running: once by a save
    /// that gets as far as its write, and once by each drain when nothing is.
    asked: std::sync::atomic::AtomicUsize,
}

impl Closable {
    /// `asked`, once a drain whose save was answered or dropped has had time to
    /// ask. Closing says nothing of a drain, which is what asks for the
    /// restart.
    async fn asked_after_the_drain(&self) -> usize {
        tokio::time::sleep(WRITE_GRACE * 4).await;
        self.asked.load(std::sync::atomic::Ordering::SeqCst)
    }
}

impl RoomDispatcher for Closable {
    fn is_idle(&self) -> bool {
        self.asked.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        !self.busy.load(std::sync::atomic::Ordering::SeqCst)
    }

    fn close_admission(&self) {
        self.closed.store(true, std::sync::atomic::Ordering::SeqCst);
    }

    fn close_admission_for_restart(&self) {
        self.close_admission();
        self.restarting
            .store(true, std::sync::atomic::Ordering::SeqCst);
    }

    fn supports_guest_admission(&self) -> bool {
        Idle.supports_guest_admission()
    }

    fn ensure_agent(
        &self,
        room: &str,
        provider: &Provider,
        job: super::super::AgentJob,
    ) -> Result<(), super::super::DispatchRefusal> {
        Idle.ensure_agent(room, provider, job)
    }

    fn ensure_guest_agent(
        &self,
        room: &str,
        provider: &Provider,
        candidate: &str,
    ) -> Result<(), super::super::DispatchRefusal> {
        Idle.ensure_guest_agent(room, provider, candidate)
    }
}

/// The desktop app restarts its child as soon as the child asks for it, so that
/// child stops admitting interviews at the save. A server the operator
/// restarts by hand keeps admitting them on the keys it runs on.
#[tokio::test]
async fn only_a_launchers_child_stops_admitting_interviews_once_it_saves() {
    let (livekit, _livekit) = livekit().await;
    for (after_save, closes) in [(AfterSave::Launcher, true), (AfterSave::Operator, false)] {
        let dispatcher = Arc::new(Closable::default());
        let server = Server::start_after(
            &livekit,
            Some(Arc::clone(&dispatcher) as Arc<dyn RoomDispatcher>),
            after_save,
        )
        .await;
        let (status, body) = server
            .save(json!({
                "code": server.code,
                "livekitApiKey": NEW_KEY,
                "livekitApiSecret": NEW_SECRET,
            }))
            .await;
        assert_eq!(status, StatusCode::OK, "{body}");
        assert_eq!(body["appRestarts"], closes);
        assert_eq!(server.summary().await["appRestarts"], closes);
        assert_eq!(
            dispatcher.closed.load(std::sync::atomic::Ordering::SeqCst),
            closes
        );

        // Closed for the restart, not as for a stop: a candidate who starts an
        // interview meanwhile is told the server is coming back.
        assert_eq!(
            dispatcher
                .restarting
                .load(std::sync::atomic::Ordering::SeqCst),
            closes
        );
    }
}

/// A config file edited by hand is a restart pending that nothing schedules: a
/// launcher's child says the app restarts it only once a save here has asked
/// for that, so the page keeps telling the person to restart it themselves.
#[tokio::test]
async fn a_config_edited_by_hand_keeps_the_restart_by_hand_notice() {
    let (livekit, _livekit) = livekit().await;
    let dispatcher = Arc::new(Closable::default());
    let server = Server::start_after(
        &livekit,
        Some(Arc::clone(&dispatcher) as Arc<dyn RoomDispatcher>),
        AfterSave::Launcher,
    )
    .await;
    assert_eq!(server.summary().await["appRestarts"], false);

    std::fs::write(
        &server.path,
        format!("{}# added by hand\n", server.contents),
    )
    .unwrap();
    let summary = server.summary().await;
    assert_eq!(summary["restartPending"], true);
    assert_eq!(summary["appRestarts"], false);
    assert!(!dispatcher.closed.load(std::sync::atomic::Ordering::SeqCst));
}

/// A launcher's child without an interviewer of its own never asks for the
/// restart, so its page tells the person to restart it by hand.
#[tokio::test]
async fn a_launchers_child_without_an_interviewer_says_it_is_restarted_by_hand() {
    let (livekit, _livekit) = livekit().await;
    let server = Server::start_after(&livekit, None, AfterSave::Launcher).await;
    assert_eq!(server.summary().await["appRestarts"], false);
    let (status, body) = server
        .save(json!({
            "code": server.code,
            "livekitApiKey": NEW_KEY,
            "livekitApiSecret": NEW_SECRET,
        }))
        .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["appRestarts"], false);
}

/// An interview admitted between the save's own check and the close still runs
/// to its end, report included, before the restart is announced.
#[tokio::test(start_paused = true)]
async fn the_restart_waits_for_an_interview_admitted_before_the_close() {
    let dispatcher = Closable::default();
    dispatcher
        .busy
        .store(true, std::sync::atomic::Ordering::SeqCst);
    let (sent, gone_out) = oneshot::channel();
    sent.send(()).unwrap();
    let drained = drain(&dispatcher, gone_out);
    tokio::pin!(drained);
    let hour = std::time::Duration::from_secs(3600);
    assert!(tokio::time::timeout(hour, &mut drained).await.is_err());

    dispatcher
        .busy
        .store(false, std::sync::atomic::Ordering::SeqCst);
    assert!(
        tokio::time::timeout(std::time::Duration::from_secs(1), drained)
            .await
            .unwrap()
    );
}

/// An interview that never ends does not hold the restart back for good: past
/// the longest interview and its report, the restart goes ahead and says the
/// drain was cut short, since every candidate is refused until it happens.
#[tokio::test(start_paused = true)]
async fn a_restart_stops_waiting_for_a_wedged_interview_at_the_drain_limit() {
    let dispatcher = Closable::default();
    dispatcher
        .busy
        .store(true, std::sync::atomic::Ordering::SeqCst);
    let (sent, gone_out) = oneshot::channel();
    sent.send(()).unwrap();
    let drained = drain(&dispatcher, gone_out);
    tokio::pin!(drained);

    // The longest interview any server allows, and most of the ten minutes its
    // report may take after it.
    let minute = std::time::Duration::from_secs(60);
    let longest = minute * (crate::config::MAX_DURATION_MIN + 9);
    assert!(
        tokio::time::timeout(longest, &mut drained).await.is_err(),
        "an interview may still be finishing"
    );
    assert!(!tokio::time::timeout(2 * minute, drained).await.unwrap());
}

/// The restart line goes out whether or not the drain saw every interview end,
/// and stderr says when it did not.
#[test]
fn the_restart_is_asked_for_after_a_drain_that_gave_up_too() {
    let (mut out, mut err) = (Vec::new(), Vec::new());
    announce_restart(true, &mut out, &mut err);
    assert_eq!(out, format!("{RESTART_LINE}\n").into_bytes());
    assert!(err.is_empty());

    let (mut out, mut err) = (Vec::new(), Vec::new());
    announce_restart(false, &mut out, &mut err);
    assert_eq!(out, format!("{RESTART_LINE}\n").into_bytes());
    assert_eq!(err, format!("codetrial: {DRAIN_OVERDUE}\n").into_bytes());
}

/// The launcher closes the server's stdin as soon as it reads the restart line,
/// so the line waits for the save's response to have gone out, however idle the
/// server already is.
#[tokio::test(start_paused = true)]
async fn the_restart_waits_for_the_save_response_to_go_out() {
    let dispatcher = Closable::default();
    let (sent, gone_out) = oneshot::channel();
    let drained = drain(&dispatcher, gone_out);
    tokio::pin!(drained);
    let hour = std::time::Duration::from_secs(3600);
    assert!(tokio::time::timeout(hour, &mut drained).await.is_err());

    // Taken by hyper is not yet written to the socket.
    sent.send(()).unwrap();
    let writing = WRITE_GRACE - std::time::Duration::from_millis(1);
    assert!(tokio::time::timeout(writing, &mut drained).await.is_err());
    assert!(
        tokio::time::timeout(std::time::Duration::from_secs(1), drained)
            .await
            .unwrap()
    );
}

/// The response goes out whole, with its length, and its receiver has a value
/// only once the transport has taken the body and asked for its end: not while
/// the body is still waiting to be read.
#[tokio::test]
async fn the_sent_signal_comes_after_the_body_is_read_out() {
    let response = json_response(StatusCode::OK, json!({ "saved": true }));
    let (sender, mut sent) = oneshot::channel();
    let response = tell_when_sent(response, sender).await;
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(
        response.headers().get(header::CONTENT_LENGTH).unwrap(),
        "14"
    );
    assert!(sent.try_recv().is_err(), "nothing has been read yet");

    // Polled by hand while the body is still alive: a reader that drops it at
    // the end would send the signal through the drop instead.
    let mut stream = response.into_body().into_data_stream();
    let chunk = stream.next().await.unwrap().unwrap();
    assert_eq!(chunk.as_ref(), br#"{"saved":true}"#);
    assert!(sent.try_recv().is_err(), "the end has not been asked for");
    assert!(stream.next().await.is_none());
    assert!(sent.try_recv().is_ok(), "the end of the stream tells");
}

/// A client that leaves before reading the response does not hold the restart
/// back: nothing more of it is coming.
#[tokio::test]
async fn the_sent_signal_also_comes_when_the_response_is_dropped_unread() {
    let (sender, mut sent) = oneshot::channel();
    let saved = json_response(StatusCode::OK, json!({ "saved": true }));
    let response = tell_when_sent(saved, sender).await;
    assert!(sent.try_recv().is_err());
    drop(response);
    assert!(sent.try_recv().is_ok());
}

/// A refused save leaves a launcher's child admitting interviews on the keys
/// it runs on: only a save that wrote new keys has anything to restart onto.
#[tokio::test]
async fn a_launchers_child_keeps_admitting_interviews_after_a_refused_save() {
    let (livekit, _livekit) = livekit().await;
    let dispatcher = Arc::new(Closable::default());
    let server = Server::start_after(
        &livekit,
        Some(Arc::clone(&dispatcher) as Arc<dyn RoomDispatcher>),
        AfterSave::Launcher,
    )
    .await;
    for (body, refused) in [
        (
            json!({ "code": "wrong", "livekitApiKey": NEW_KEY, "livekitApiSecret": NEW_SECRET }),
            StatusCode::FORBIDDEN,
        ),
        (
            json!({ "code": server.code, "livekitApiKey": "old-key" }),
            StatusCode::BAD_REQUEST,
        ),
        (
            json!({ "code": server.code, "livekitApiKey": NEW_KEY, "livekitApiSecret": "wrong" }),
            StatusCode::BAD_REQUEST,
        ),
    ] {
        let (status, error) = server.save(body).await;
        assert_eq!(status, refused, "{error}");
    }
    assert_eq!(dispatcher.asked_after_the_drain().await, 0);
    assert!(!dispatcher.closed.load(std::sync::atomic::Ordering::SeqCst));
    server.unchanged();

    // After a save that did schedule the restart, a refused one must not ask
    // for a second: the shell would keep that request while it starts the new
    // server, and restart the new server as soon as it is ready.
    let (status, body) = server
        .save(json!({
            "code": server.code,
            "livekitApiKey": NEW_KEY,
            "livekitApiSecret": NEW_SECRET,
        }))
        .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let (status, error) = server
        .save(json!({ "code": "wrong", "livekitApiKey": NEW_KEY, "livekitApiSecret": NEW_SECRET }))
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN, "{error}");
    assert_eq!(dispatcher.asked_after_the_drain().await, 2);
}

/// The save's own response holds the restart back until it has been taken: a
/// launcher that reads the restart line ends the server at once.
#[tokio::test]
async fn a_save_holds_the_restart_until_its_response_is_taken() {
    let (livekit, _livekit) = livekit().await;
    let scratch = Scratch::dir("setup-edit");
    let (_, context) = launchers_child(&livekit, &scratch);
    let watched = Arc::new(Closable::default());
    let dispatcher = Arc::clone(&watched) as Arc<dyn RoomDispatcher>;
    let submission = json!({
        "code": "code",
        "livekitApiKey": NEW_KEY,
        "livekitApiSecret": NEW_SECRET,
    });
    let response = context.save(&submission, Some(&dispatcher)).await;
    assert_eq!(response.status(), StatusCode::OK);

    // The drain asks whether anything is running only once the response has
    // gone out, so a question after the save's own is the drain moving on.
    let asked = || watched.asked.load(std::sync::atomic::Ordering::SeqCst);
    let before = asked();
    tokio::time::sleep(WRITE_GRACE * 2).await;
    assert_eq!(asked(), before, "the response has not been taken yet");
    drop(response);
    tokio::time::sleep(WRITE_GRACE * 2).await;
    assert!(asked() > before, "the drain goes on once it has");
}

/// A save whose write failed left the old keys in the file, so it has nothing
/// to restart onto and admission stays open.
#[cfg(unix)]
#[tokio::test]
async fn a_save_that_could_not_write_asks_for_no_restart() {
    use std::os::unix::fs::PermissionsExt;

    let (livekit, _livekit) = livekit().await;
    let dispatcher = Arc::new(Closable::default());
    let server = Server::start_after(
        &livekit,
        Some(Arc::clone(&dispatcher) as Arc<dyn RoomDispatcher>),
        AfterSave::Launcher,
    )
    .await;
    let folder = server.path.parent().unwrap();
    let mode = |mode| std::fs::set_permissions(folder, PermissionsExt::from_mode(mode)).unwrap();
    mode(0o500);

    // Root writes into a folder whatever its mode, so nothing fails.
    if std::fs::write(folder.join("probe"), "").is_ok() {
        return;
    }
    let (status, body) = server
        .save(json!({
            "code": server.code,
            "livekitApiKey": NEW_KEY,
            "livekitApiSecret": NEW_SECRET,
        }))
        .await;
    mode(0o700);
    assert_eq!(status, StatusCode::INTERNAL_SERVER_ERROR, "{body}");
    assert_eq!(server.summary().await["appRestarts"], false);
    assert_eq!(dispatcher.asked_after_the_drain().await, 1);
    assert!(!dispatcher.closed.load(std::sync::atomic::Ordering::SeqCst));
}

#[cfg(windows)]
#[test]
fn windows_replacement_is_owner_only_in_a_folder_everyone_can_read() {
    use windows_permissions::constants::{SeObjectType, SecurityInformation};
    use windows_permissions::wrappers::{GetNamedSecurityInfo, SetNamedSecurityInfo};
    use windows_permissions::{LocalBox, SecurityDescriptor};

    let scratch = Scratch::dir("setup-edit");
    let path = config_file(&scratch, "LIVEKIT_API_KEY=old\n");
    let owner = GetNamedSecurityInfo(
        &path,
        SeObjectType::SE_FILE_OBJECT,
        SecurityInformation::Owner,
    )
    .unwrap()
    .owner()
    .unwrap()
    .to_string();

    // A DACL as its flags and its entries. Windows sets flags of its own, such
    // as `AI`, so of those only `P`, protected, is asserted.
    let split = |sddl: std::ffi::OsString| {
        let sddl = sddl.to_string_lossy().into_owned();
        let (flags, entries) = sddl.split_once('(').unwrap();
        (flags.to_string(), format!("({entries}"))
    };
    let dacl = |target: &Path| {
        split(
            GetNamedSecurityInfo(
                target,
                SeObjectType::SE_FILE_OBJECT,
                SecurityInformation::Dacl,
            )
            .unwrap()
            .as_sddl()
            .unwrap(),
        )
    };
    let protect = |target: &Path, sddl: String| {
        let descriptor: LocalBox<SecurityDescriptor> = sddl.parse().unwrap();
        SetNamedSecurityInfo(
            target,
            SeObjectType::SE_FILE_OBJECT,
            SecurityInformation::Dacl | SecurityInformation::ProtectedDacl,
            None,
            None,
            descriptor.dacl(),
            None,
        )
        .unwrap();
    };

    // Everyone may read what the folder holds, and the config is its owner's.
    protect(
        &scratch,
        format!("D:P(A;OICI;FA;;;{owner})(A;OICI;FR;;;WD)"),
    );
    protect(&path, format!("D:P(A;;FA;;;{owner})"));
    assert!(dacl(&scratch).1.contains(";WD)"));

    replace_file(&path, "LIVEKIT_API_KEY=new\n").unwrap();
    let (_, owner_only) = split(
        format!("D:P(A;;FA;;;{owner})")
            .parse::<LocalBox<SecurityDescriptor>>()
            .unwrap()
            .as_sddl()
            .unwrap(),
    );
    let (flags, entries) = dacl(&path);
    assert!(flags.contains('P'), "{flags}");
    assert_eq!(entries, owner_only);
    assert_eq!(
        std::fs::read_to_string(&path).unwrap(),
        "LIVEKIT_API_KEY=new\n"
    );
}
