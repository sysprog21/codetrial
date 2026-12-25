//! The router's shape, and what does not belong to another file here.
//!
//! Split out of `tests/web.rs`, which is still the test target: cargo
//! discovers only `tests/*.rs`, so this compiles as a module of that one
//! binary rather than relinking the crate for a file of its own.

use super::*;

/// The callback answers 502 on two separate legs -- a refused token exchange
/// and a refused profile request -- so the status alone cannot say which one
/// ran. The message is the only thing that tells them apart, which is why this
/// pins the text and not just the code: without it, a token exchange that had
/// stopped working entirely would still satisfy every 502 assertion in this
/// file, because the profile leg it never reaches is the one they were really
/// describing.
///
/// The stub refuses any `code` but the fixture, so asking for a different one
/// is enough to fail the exchange while leaving `/user` perfectly healthy.
#[tokio::test]
async fn a_refused_code_exchange_names_the_token_leg_not_the_profile_leg() {
    let (github_base, github_server) = spawn_mock_github().await;
    let path = std::env::temp_dir().join(format!(
        "codetrial-callback-bad-code-{}-{}.db",
        std::process::id(),
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    let mut config = web_config();
    config.github_client_id = Some("client".to_string());
    config.github_client_secret = Some("secret".to_string());
    config.session_secret = Some("session-secret".to_string());
    config.db_path = Some(path.clone());
    config.github_oauth_base_url = Some(github_base.clone());
    config.github_api_base_url = Some(github_base);

    // The schema is created once at startup, not per request, so a caller that
    // builds the router directly has to do what `main` does.
    initialize_account_database(&path).unwrap();
    let (base, server) = spawn_web_server(config).await;
    let client = no_redirect_client();

    let response = callback_with_state(&client, &base, "stale").await;

    assert_eq!(response.status(), 502);
    assert!(
        clears_state_cookie(response.headers()),
        "a failed exchange still spends the state"
    );

    let body = response.text().await.unwrap();
    assert!(
        body.contains("GitHub token exchange failed"),
        "a refused code must fail the token exchange, not the profile request"
    );
    assert!(
        !body.contains("GitHub profile request failed"),
        "the error must not be mistaken for a profile request failure"
    );

    server.shutdown().await;
    github_server.shutdown().await;
    remove_database(path).await;
}

/// The callback only accepts the login it started.
///
/// `/api/login` mints a state token, signs it into a cookie, and puts the same
/// value in the authorize URL; the callback is what compares them, and that
/// comparison is the only thing standing between a candidate and a session
/// somebody else's browser was made to create. Nothing asserted it: the whole
/// cookie lookup and the equality below it were deleted and every test in this
/// file still passed.
///
/// The happy path at the end is the other half. It is the only place the two
/// ends are checked against each other rather than against a fixture, so a
/// callback that demanded a state nothing mints would be caught here rather
/// than in a browser.
#[tokio::test]
async fn the_oauth_callback_requires_the_state_it_minted() {
    let (github_base, github_server) = spawn_mock_github().await;
    let path = account_db_path("oauth-state");
    initialize_account_database(&path).unwrap();
    let mut config = web_config();
    config.github_client_id = Some(MOCK_GITHUB_CLIENT_ID.to_string());
    config.github_client_secret = Some(MOCK_GITHUB_CLIENT_SECRET.to_string());
    config.session_secret = Some("session-secret".to_string());
    config.db_path = Some(path.clone());
    config.github_oauth_base_url = Some(github_base.clone());
    config.github_api_base_url = Some(github_base);
    let (base, server) = spawn_web_server(config).await;
    let client = no_redirect_client();

    // The pair the server itself just handed out, rather than a fixture: what
    // is under test is that these two are compared, so both have to come from
    // the same `/api/login`.
    let started = client
        .get(format!("{base}/api/login"))
        .send()
        .await
        .unwrap();
    assert_eq!(started.status(), 302);
    let minted = query_parameter(
        started.headers().get("location").unwrap().to_str().unwrap(),
        "state",
    )
    .expect("the authorize URL carries a state token");
    let minted_cookie = cookie_pair(started.headers(), "codetrial_oauth_state");

    let callback = |cookie: Option<String>, state: &str| {
        let client = client.clone();
        let url = format!("{base}/api/callback?code={MOCK_GITHUB_CODE}&state={state}");
        async move {
            let request = client.get(url);
            match cookie {
                Some(cookie) => request.header("cookie", cookie).send().await.unwrap(),
                None => request.send().await.unwrap(),
            }
        }
    };

    let missing_or_expired_message = "Your GitHub sign-in expired, or it started at a different address of this site. Use the link below to sign in again from this address.";

    for (why, cookie, state, message) in [
        (
            "no state cookie at all",
            None,
            minted.clone(),
            missing_or_expired_message,
        ),
        (
            "a state cookie nobody signed",
            Some(format!("codetrial_oauth_state={minted}")),
            minted.clone(),
            missing_or_expired_message,
        ),
        (
            "a state cookie signed with another secret",
            Some(format!(
                "codetrial_oauth_state={}",
                state_cookie(&minted, "another-session-secret")
            )),
            minted.clone(),
            missing_or_expired_message,
        ),
        (
            "a state signed longer ago than it lives",
            Some(format!(
                "codetrial_oauth_state={}",
                state_cookie_aged(&minted, "session-secret", 10 * 60 + 1)
            )),
            minted.clone(),
            missing_or_expired_message,
        ),
        (
            "the minted state signed as a session cookie instead",
            Some(format!(
                "codetrial_oauth_state={}",
                signed_cookie(
                    "codetrial_session",
                    &format!("{}:{minted}", codetrial::current_epoch_seconds_i64()),
                    "session-secret",
                )
            )),
            minted.clone(),
            missing_or_expired_message,
        ),
        (
            "a state parameter this browser was never given",
            Some(minted_cookie.clone()),
            "state-from-somewhere-else".to_string(),
            "The GitHub sign-in verification state did not match. Please try signing in again.",
        ),
    ] {
        let refused = callback(cookie, &state).await;
        assert!(
            clears_state_cookie(refused.headers()),
            "{why}: a refused callback tells the browser to drop the state"
        );
        let body = failure_page(refused, 401).await;

        assert!(body.contains("GitHub sign-in failed"), "{why}");
        assert!(body.contains("href=\"/api/login\""), "{why}");
        assert!(body.contains(message), "{why}");
    }

    // A code with no state, and a state with no code, are the client's mistake
    // rather than a forgery, and answer as one.
    for query in ["code=ok", "state=whatever", ""] {
        let incomplete = get(
            &client,
            &format!("{base}/api/callback?{query}"),
            &minted_cookie,
        )
        .await;

        assert!(clears_state_cookie(incomplete.headers()), "{query:?}");
        let body = failure_page(incomplete, 400).await;

        let expected_message = if query == "code=ok" {
            "The GitHub sign-in verification state is missing. Please try again."
        } else {
            "GitHub did not return an authorization code."
        };

        assert!(body.contains(expected_message), "{query:?}");
        assert!(body.contains("href=\"/api/login\""), "{query:?}");
    }

    // And the pair this server minted completes the sign-in, so the refusals
    // above are a comparison rather than a callback that refuses everyone.
    let accepted = callback(Some(minted_cookie.clone()), &minted).await;
    assert_eq!(accepted.status(), 302);
    assert!(
        accepted
            .headers()
            .get_all("set-cookie")
            .iter()
            .any(|value| value.to_str().unwrap().starts_with("codetrial_session=")),
        "the matched state is what a session is issued against"
    );

    // The same pair, percent-encoded. Both parameters are decoded before they
    // are used -- `state` to compare against the cookie, `code` to post to
    // GitHub -- and nothing else in this suite reaches that branch, because
    // every value this server mints is already unreserved and is echoed back
    // verbatim. GitHub is under no obligation to echo it back that way.
    let percent_first = |value: &str| format!("%{:02X}{}", value.as_bytes()[0], &value[1..]);
    let encoded = get(
        &client,
        &format!(
            "{base}/api/callback?code={}&state={}",
            percent_first(MOCK_GITHUB_CODE),
            percent_first(&minted)
        ),
        &minted_cookie,
    )
    .await;
    assert_eq!(
        encoded.status(),
        302,
        "an encoded callback has to decode to the code and the state that were minted"
    );

    server.shutdown().await;
    github_server.shutdown().await;
    remove_database(path).await;
}

/// The lobby preselects the operator's length, so the server has to say what
/// it is; the page cannot read `CODETRIAL_DURATION_MIN` itself. What it says is
/// the length `/api/token` would grant: inside the range, and no longer than
/// the recording cap.
#[tokio::test]
async fn the_session_reports_the_default_length_it_would_grant() {
    for (configured, recording, expected) in [
        (30, None, 30),
        (5, None, MIN_DURATION_MIN),
        (120, None, MAX_DURATION_MIN),
        (
            120,
            Some(recording_config()),
            recording_config().max_minutes,
        ),
    ] {
        let mut config = web_config();
        config.default_duration_min = configured;
        config.recording = recording;
        let (base, server) = spawn_web_server(config).await;

        let session = http_client()
            .get(format!("{base}/api/session"))
            .send()
            .await
            .unwrap()
            .json::<Value>()
            .await
            .unwrap();

        assert_eq!(
            session["defaultDurationMin"], expected,
            "configured {configured}"
        );
        server.shutdown().await;
    }
}

/// The same endpoint on a server that records nothing, so the cap is the range
/// the endpoint has always offered rather than a number the lobby invents.
#[tokio::test]
async fn a_server_that_does_not_record_caps_nothing_beyond_the_range() {
    let (base, server) = spawn_web_server(web_config()).await;

    let session = http_client()
        .get(format!("{base}/api/session"))
        .send()
        .await
        .unwrap()
        .json::<Value>()
        .await
        .unwrap();

    assert_eq!(session["maxDurationMin"], MAX_DURATION_MIN);
    server.shutdown().await;
}

#[tokio::test]
async fn session_reports_recording_availability_for_signed_in_accounts() {
    for (has_recorder, has_verified_email) in [(false, true), (true, false), (true, true)] {
        let (config, cookie, path) = signed_in_web_config("session-recording");
        run(
            &path,
            "UPDATE users SET email = 'one@example.test', email_verified = ?1 WHERE id = 1",
            [has_verified_email],
        );

        // Inject the recorder with no recording config on the router, so a
        // check against configuration instead of the running service fails.
        let (base, server) = if has_recorder {
            let recorder = codetrial::recording::Recorder {
                provider: std::sync::Arc::new(FakeRecordingProvider::default()),
                clock: std::sync::Arc::new(codetrial::recording::SystemClock),
                delivery: None,
                config: recording_config(),
            };
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let base = format!("http://{}", listener.local_addr().unwrap());
            let service = codetrial::web::web_service_with_recorder(config, None, recorder);
            (base, spawn_test_server(listener, service))
        } else {
            spawn_web_server(config).await
        };
        let client = http_client();
        let url = format!("{base}/api/session");
        let signed_in = get(&client, &url, &cookie)
            .await
            .error_for_status()
            .unwrap()
            .json::<Value>()
            .await
            .unwrap();
        assert_eq!(signed_in["signedIn"], true);
        assert_eq!(signed_in["user"]["login"], "one");
        assert_eq!(
            signed_in["recordingAvailable"],
            has_recorder && has_verified_email
        );

        let signed_out = client
            .get(&url)
            .send()
            .await
            .unwrap()
            .error_for_status()
            .unwrap()
            .json::<Value>()
            .await
            .unwrap();
        assert_eq!(signed_out["signedIn"], false);
        assert!(signed_out.get("recordingAvailable").is_none());
        server.shutdown().await;
        remove_database(path).await;
    }
}

#[test]
fn router_routes_match_a_fixed_allowlist() {
    let routes = declared_routes();
    let mut allowed = vec![
        "/healthz",
        "/runtime-config.js",
        "/setup",
        "/api/setup",
        "/api/token",
        "/api/token/release",
        "/api/task-reviews/{room}",
        "/api/task-sets/{set_id}/tasks/{task_id}",
        "/api/task-sets/{set_id}/tasks/{task_id}/attempts",
        "/api/task-sets/{set_id}/unlock",
        "/api/defense",
        "/api/defense/begin",
        "/api/defense/predict",
        "/api/defense/run",
        "/api/defense/models",
        "/api/defense/simulate",
        "/api/defense/claim",
        "/api/documents/{kind}",
        "/api/observer-token",
        "/api/login",
        "/api/callback",
        "/api/github/device",
        "/api/github/device/poll",
        "/api/session",
        "/api/logout",
        "/api/update",
        "/api/recordings",
        "/api/recordings/{id}",
        "/api/recordings/{id}/events",
        "/api/reports",
        "/api/reports/{id}",
        "/api/interviews",
        "/api/interviews/{id}/consent",
        "/api/interviews/{id}/recording",
        "/api/interviews/{id}/events",
        "/api/recording/replay",
        "/api/recording/webhook",
    ];
    allowed.sort_unstable();

    assert_eq!(
        routes, allowed,
        "the route list changed; a new one has to be added here deliberately, and none of them \
         may accept media"
    );
}

/// Every route that acts on an account rejects a request carrying no session.
///
/// These handlers take an `Owner` extractor rather than checking inline. The
/// compiler proves the extractor runs; this proves what it answers when nobody
/// is signed in, for every owner-scoped route rather than the five that had
/// coverage scattered through tests/web/accounts/mod.rs.
///
/// The second half keeps the first half honest. The table is hand-written, so
/// a thirteenth owner-scoped route would otherwise join nothing: instead every
/// route `declared_routes` finds has to appear either here or in the anonymous
/// list, and a new one fails until someone says which it is.
#[tokio::test]
async fn every_owner_scoped_route_refuses_an_anonymous_request() {
    let (base, server, path, client, _cookie) = recorded_server("anon-owner-routes").await;
    let owner_scoped = [
        // Owner-scoped despite not being an `Owner` extractor: it resolves the
        // session itself and then asks whether that account is the one
        // `/api/token` minted the room for. It sat in the anonymous list below
        // for want of anywhere else, which said the opposite.
        (reqwest::Method::POST, "/api/observer-token"),
        (reqwest::Method::GET, "/api/task-reviews/{room}"),
        (
            reqwest::Method::GET,
            "/api/task-sets/{set_id}/tasks/{task_id}",
        ),
        (reqwest::Method::POST, "/api/task-sets/{set_id}/unlock"),
        (
            reqwest::Method::POST,
            "/api/task-sets/{set_id}/tasks/{task_id}/attempts",
        ),
        (reqwest::Method::GET, "/api/defense"),
        (reqwest::Method::POST, "/api/defense/begin"),
        (reqwest::Method::POST, "/api/defense/predict"),
        (reqwest::Method::POST, "/api/defense/run"),
        (reqwest::Method::POST, "/api/defense/models"),
        (reqwest::Method::POST, "/api/defense/simulate"),
        (reqwest::Method::POST, "/api/defense/claim"),
        (reqwest::Method::GET, "/api/reports"),
        (reqwest::Method::POST, "/api/reports"),
        (reqwest::Method::DELETE, "/api/reports"),
        (reqwest::Method::DELETE, "/api/reports/{id}"),
        (reqwest::Method::POST, "/api/interviews"),
        (reqwest::Method::DELETE, "/api/interviews/{id}/consent"),
        (reqwest::Method::POST, "/api/interviews/{id}/recording"),
        (reqwest::Method::GET, "/api/interviews/{id}/recording"),
        (reqwest::Method::POST, "/api/interviews/{id}/events"),
        (reqwest::Method::GET, "/api/recordings"),
        (reqwest::Method::GET, "/api/recordings/{id}"),
        (reqwest::Method::GET, "/api/recordings/{id}/events"),
    ];

    for (method, route) in owner_scoped.clone() {
        let target = route.replace("{id}", "some-interview");
        let status = client
            .request(method.clone(), format!("{base}{target}"))
            .json(&json!({}))
            .send()
            .await
            .unwrap()
            .status();
        assert_eq!(status, 401, "{method} {target} answered {status}, not 401");
    }

    // Routes that answer without a session. The two LiveKit paths belong here
    // because they authenticate a signed machine principal against a room
    // rather than a person against a cookie.
    let anonymous = [
        "/healthz",
        "/api/token",
        // Local document review works without a signed-in account.
        "/api/documents/{kind}",
        // Guests release their own starts, so the join token is the credential
        // here and not a session.
        "/api/token/release",
        "/api/login",
        "/api/callback",
        // A device sign-in creates the session these routes would ask for.
        "/api/github/device",
        "/api/github/device/poll",
        "/api/session",
        "/api/logout",
        // Two commits, both public, and an answer cached for every caller, so
        // asking without a session cannot make the server ask GitHub more.
        "/api/update",
        "/runtime-config.js",
        // Change keys asks for the code its launch printed instead.
        "/setup",
        "/api/setup",
        codetrial::recording::WEBHOOK_ROUTE,
        codetrial::recording::REPLAY_ROUTE,
    ];
    for route in declared_routes() {
        let known = owner_scoped.iter().any(|(_, path)| *path == route)
            || anonymous.contains(&route.as_str());
        assert!(
            known,
            "{route} is in the router but is classified neither owner-scoped nor \
             anonymous; add it to one of the two lists in this test"
        );
    }

    server.shutdown().await;
    remove_database(path).await;
}

/// Without an account database there is no session to read. A caller of a
/// route that needs an account is told the feature is off, not that they are
/// signed out, which would send them to a sign-in that cannot work.
#[tokio::test]
async fn an_owner_route_without_accounts_says_so_instead_of_asking_to_sign_in() {
    let (base, _server) = spawn_web_server(web_config()).await;
    let response = http_client()
        .get(format!("{base}/api/reports"))
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), 404);
    assert_eq!(
        response.json::<Value>().await.unwrap()["error"],
        "GitHub username recording is not configured."
    );
}

/// A server with no recording configured answers every recording route a
/// signed-in caller reaches with the same coded 404, before reading a body.
#[tokio::test]
async fn a_server_that_records_nothing_says_so_on_its_recording_routes() {
    let (config, cookie, path) = signed_in_web_config("records-nothing");
    let (base, server) = spawn_web_server(config).await;
    let client = http_client();
    for route in ["/api/interviews", "/api/interviews/none/recording"] {
        let response = client
            .post(format!("{base}{route}"))
            .header("cookie", &cookie)
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), 404, "{route}");
        let body: Value = response.json().await.unwrap();
        assert_eq!(body["code"], "recording_not_enabled", "{route}");
    }
    server.shutdown().await;
    remove_database(path).await;
}

/// The batch cap is a count the page can fill exactly: a batch of
/// `MAX_REPLAY_BATCH` events is stored, and only one more is refused.
#[tokio::test]
async fn a_replay_batch_of_exactly_the_cap_is_stored() {
    let (base, server, path, client, cookie) = recorded_server("replay-batch-cap").await;
    let interview = start_interview(&client, &base, &cookie).await;
    let event = json!({
        "v": codetrial::recording::REPLAY_VERSION,
        "kind": "transcript",
        "at": 1_770_000_000_000i64,
        "payload": { "text": "hello" }
    });
    for (count, status) in [
        (codetrial::recording::MAX_REPLAY_BATCH, 200),
        (codetrial::recording::MAX_REPLAY_BATCH + 1, 413),
    ] {
        let response = client
            .post(format!("{base}/api/interviews/{interview}/events"))
            .header("cookie", &cookie)
            .json(&json!({ "events": vec![event.clone(); count] }))
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), status, "{count} events");
    }
    server.shutdown().await;
    remove_database(path).await;
}
