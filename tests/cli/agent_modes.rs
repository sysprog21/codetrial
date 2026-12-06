//! How the binary's modes read their configuration.
//!
//! Split out of `tests/cli.rs`, which is still the test target.

use super::*;

/// Every mode that reads configuration refuses without a file, and says which
/// file it wanted. One test over the modes rather than one test each: the
/// assertion is the same sentence three times, and a mode added to MODES that
/// forgets this belongs in this list rather than in a fourth copy.
///
/// `web` is not here: a missing config is a cold start for it, covered by
/// `binary_web_serves_a_setup_page_when_no_config_exists`.
#[test]
fn binary_modes_that_read_configuration_require_a_primary_config_file() {
    for args in [
        &["run-livekit", "interview-fixed"][..],
        &["check-gemini"][..],
    ] {
        let (code, stdout, stderr) = run_cli_args(args);

        assert_eq!(code, 1, "{args:?}: {stderr}");
        assert!(stdout.is_empty(), "{args:?}: {stdout}");
        assert!(
            stderr.contains("required configuration file is missing"),
            "{args:?}: {stderr}"
        );
    }
}

/// A length outside 10 to 90 is named once at startup, by `codetrial web` and
/// by the agent modes alike, as `docs/interview-length.md` says: `check-gemini`
/// would otherwise boot its session on 90 without a word, and a second reader
/// that printed it too would say it twice.
#[test]
fn binary_modes_name_a_duration_that_was_clamped_once() {
    let dir = temp_path("duration-clamped");
    std::fs::create_dir_all(&dir).unwrap();
    let config = dir.join("codetrial.env.local");
    std::fs::write(
        &config,
        "CODETRIAL_DURATION_MIN=500\nCODETRIAL_WEB_ADDR=127.0.0.1:1\n",
    )
    .unwrap();
    let runs: Vec<_> = ["web", "check-gemini"]
        .into_iter()
        .map(|mode| {
            (
                mode,
                run_cli_args(&[mode, "--config", config.to_str().unwrap()]),
            )
        })
        .collect();
    let _ = std::fs::remove_dir_all(dir);

    for (mode, (code, _, stderr)) in runs {
        assert_eq!(code, 1, "{mode}: {stderr}");
        assert_eq!(
            stderr
                .matches("CODETRIAL_DURATION_MIN \"500\" is outside 10 to 90; read as 90")
                .count(),
            1,
            "{mode}: {stderr}"
        );
    }
}

/// `check-gemini` opens the Live socket a config file names in
/// `CODETRIAL_GEMINI_LIVE_URL`, with the file's key in the query. The file and
/// not the environment, because the environment is the one a `--data-dir`
/// install never reads.
#[test]
#[expect(
    clippy::result_large_err,
    reason = "the handshake callback's error type is a full HTTP response"
)]
fn binary_check_gemini_opens_the_live_url_the_config_file_names() {
    use tokio_tungstenite::tungstenite::{Message, accept_hdr, handshake::server::Request};

    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    let mock = thread::spawn(move || {
        let (socket, _) = listener.accept().unwrap();
        let mut uri = String::new();
        let mut socket = accept_hdr(socket, |request: &Request, response| {
            uri = request.uri().to_string();
            Ok(response)
        })
        .unwrap();
        socket.read().unwrap();
        socket
            .send(Message::Text(r#"{"setupComplete":{}}"#.into()))
            .unwrap();
        let _ = socket.read();
        uri
    });

    let dir = temp_path("live-url-config");
    std::fs::create_dir_all(&dir).unwrap();
    let config = dir.join("codetrial.env.local");
    std::fs::write(
        &config,
        format!(
            "LIVEKIT_URL=wss://example.livekit.cloud\nLIVEKIT_API_KEY=key\n\
             LIVEKIT_API_SECRET=secret\nGOOGLE_API_KEY=file-key\n\
             CODETRIAL_GEMINI_LIVE_URL=ws://{addr}/live\n"
        ),
    )
    .unwrap();
    let (code, stdout, stderr) =
        run_cli_args(&["check-gemini", "--config", config.to_str().unwrap()]);
    let _ = std::fs::remove_dir_all(dir);

    assert_eq!(code, 0, "{stderr}");
    assert!(stdout.contains("Gemini setupComplete"), "{stdout}");
    assert_eq!(mock.join().unwrap(), "/live?key=file-key");
}
