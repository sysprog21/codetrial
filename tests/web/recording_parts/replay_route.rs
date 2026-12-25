// The replay route the recording template reads: what it answers when its
// storage fails, and which tokens it refuses.

/// A page's token for the room is not the recorder's. A pinned room is handed
/// from one interview to the next, and a candidate or observer token kept from
/// an earlier one would otherwise read whichever replay holds the room now.
#[tokio::test]
async fn the_replay_route_refuses_the_tokens_this_server_mints_for_pages() {
    let (base, server, path, client, cookie) = recorded_server("replay-page-tokens").await;
    let interview = start_interview(&client, &base, &cookie).await;
    let room = "interview-abc12345";
    insert_recording(&path, "rec-pages", &interview, "recording");
    let status = |identity: &'static str| {
        let token = codetrial::token::livekit_token(codetrial::token::LivekitTokenInput {
            api_key: "devkey",
            api_secret: "devsecret",
            identity,
            name: "page",
            room,
            metadata: "",
            agent: false,
            now_seconds: codetrial::current_epoch_seconds(),
        })
        .unwrap();
        let request = client
            .get(format!("{base}/api/recording/replay"))
            .header("authorization", token);
        async move { request.send().await.unwrap().status() }
    };

    assert_eq!(status("EG_recorder").await, 200, "the recorder reads it");
    for identity in ["candidate-earlier", "observer-earlier"] {
        assert_eq!(status(identity).await, 401, "{identity}");
    }

    server.shutdown().await;
    remove_database(path).await;
}

/// A storage failure is not the same answer as no such recording.
///
/// This route is what the recording template asks before it decides a replay
/// exists. A read that failed used to arrive as `404`, which tells the template
/// the recording is gone: a permanent answer to a temporary condition, and one
/// no caller retries.
#[tokio::test]
async fn a_replay_read_that_fails_is_not_reported_as_missing() {
    let (base, server, path, client, cookie) = recorded_server("replay-read-error").await;
    let interview = start_interview(&client, &base, &cookie).await;
    let room = "interview-abc12345";
    insert_recording(&path, "rec-err", &interview, "recording");
    let token = recorder_token(room, "devsecret");
    let replay = |token: String| {
        let url = format!("{base}/api/recording/replay");
        let client = client.clone();
        async move {
            client
                .get(url)
                .header("authorization", token)
                .send()
                .await
                .unwrap()
        }
    };

    assert_eq!(
        replay(token.clone()).await.status(),
        200,
        "the room this token names has a recording to read"
    );

    // The table out from under the read, which is the shape a storage failure
    // takes here: the query errors rather than returning no rows.
    rusqlite::Connection::open(&path)
        .unwrap()
        .execute_batch("DROP TABLE recordings")
        .unwrap();

    let broken = replay(token).await;
    assert_eq!(
        broken.status(),
        500,
        "a failed read is not the answer 'no such recording'"
    );

    server.shutdown().await;
    remove_database(path).await;
}
