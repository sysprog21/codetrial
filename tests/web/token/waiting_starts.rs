//! How the token route treats the starts an account holds that no candidate
//! has joined.

use super::token::start_through;
use super::*;

/// The dispatcher bounds what one account may leave waiting, and the route
/// says so to the candidate in terms they can act on. 429, not 503: the server
/// has room, and this account is the one over its share.
#[tokio::test]
async fn an_account_over_its_waiting_starts_is_told_to_join_or_close_one() {
    let dispatcher = std::sync::Arc::<RecordingDispatcher>::default();
    dispatcher
        .too_many_waiting
        .store(true, std::sync::atomic::Ordering::Relaxed);
    let (status, body) = start_through("dispatch-waiting", &dispatcher).await;

    assert_eq!(status, 429);
    let error = body["error"].as_str().unwrap();
    assert!(error.contains("waiting to start"), "{body}");
    assert!(
        !error.contains("as many interviews"),
        "not a full server: {body}"
    );
    assert!(body.get("token").is_none(), "a refused start has no token");
}

/// The count is by account, so the route has to name the account on every
/// signed-in start. It used to be read off the recorded consent, which a
/// deployment that does not record has none of, so its accounts were never
/// counted.
#[tokio::test]
async fn a_signed_in_start_names_its_account_to_the_dispatcher() {
    let dispatcher = std::sync::Arc::<RecordingDispatcher>::default();
    let (status, _) = start_through("dispatch-owner", &dispatcher).await;
    assert_eq!(status, 200);

    let owners = dispatcher.owners.lock().unwrap().clone();
    assert_eq!(owners.len(), 1);
    assert!(
        owners[0].is_some(),
        "the start was made by an account: {owners:?}"
    );
}

/// A pinned room passes from one start to the next. A guest has no account to
/// hand it to, so their start has to end what the interview before granted, or
/// its owner could still take a seat and listen to the guest.
#[tokio::test]
async fn a_guest_start_ends_the_last_owners_view_of_the_room() {
    let (mut config, cookie, db_path) = signed_in_web_config("guest-takes-room");
    config.fixed_room_name = Some("interview-local".to_string());
    let (base, server) = spawn_web_server_with_guest_dispatcher(config).await;
    let client = http_client();
    let observe = || async {
        client
            .post(format!("{base}/api/observer-token"))
            .header("cookie", &cookie)
            .json(&json!({ "roomName": "interview-local" }))
            .send()
            .await
            .unwrap()
            .status()
    };

    let owned = post_token(&client, &base, &cookie, &json!({})).await;
    assert_eq!(owned.status(), 200);
    assert_eq!(observe().await, 200);

    let guest = post_token(&client, &base, "", &json!({})).await;
    assert_eq!(guest.status(), 200);
    assert_eq!(guest.json::<Value>().await.unwrap()["guest"], true);
    assert_eq!(observe().await, 403);

    server.shutdown().await;
    remove_database(db_path).await;
}
