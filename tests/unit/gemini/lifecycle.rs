//! The `tests` module of `src/gemini/lifecycle.rs`, which declares this file by
//! path.

use std::time::Duration;

use futures_util::SinkExt;
use tokio::io::AsyncReadExt;
use tokio_tungstenite::tungstenite::Message;

use crate::gemini::tests::{live_config, live_server};
use crate::gemini::{CLOSE_TIMEOUT, open_live_session_at};

/// The room keeps a session through report delivery and recovery, minutes past
/// its shutdown. A close the peer never took must not hold the connection open
/// for that time, so the peer sees the end while the session is still owned.
#[tokio::test]
async fn a_failed_close_releases_the_connection_while_the_session_is_kept() {
    let config = live_config(&[]);
    let boot = crate::runtime::bootstrap(&config, "failed-close", Some("two-sum"), 45);
    let (resume, resumed) = tokio::sync::oneshot::channel::<()>();
    let (url, peer) = live_server(|socket| async move {
        let mut socket = socket.into_inner();
        resumed.await.unwrap();
        let mut bytes = vec![0; 1 << 16];
        while socket.read(&mut bytes).await.is_ok_and(|read| read > 0) {}
    })
    .await;
    let mut session = open_live_session_at(&url, &boot, None).await.unwrap();

    // Fill the buffers, so the close is what meets the stall.
    let chunk = vec![0; 1 << 16];
    while tokio::time::timeout(
        Duration::from_millis(200),
        session
            .writer_for_test()
            .send(Message::Binary(chunk.clone().into())),
    )
    .await
    .is_ok_and(|sent| sent.is_ok())
    {}
    let closed = tokio::time::timeout(CLOSE_TIMEOUT * 2, session.shutdown())
        .await
        .expect("a close is bounded");
    assert!(closed.is_err(), "the peer was not reading");

    resume.send(()).unwrap();
    tokio::time::timeout(Duration::from_secs(5), peer)
        .await
        .expect("the kept session still holds its connection")
        .unwrap();
    session.shutdown().await.unwrap();
}

/// A checkpoint is dated when its frame arrived, the clock the frame's events
/// carry, so what the room heard after it is measured against one time.
#[tokio::test]
async fn a_checkpoint_is_dated_when_its_frame_arrived() {
    let config = live_config(&[]);
    let boot = crate::runtime::bootstrap(&config, "dated-checkpoint", Some("two-sum"), 45);
    let (url, server) = live_server(|mut socket| async move {
        let frame = r#"{"sessionResumptionUpdate":{"newHandle":"h","resumable":true},"serverContent":{"turnComplete":true}}"#;
        socket.send(Message::Text(frame.into())).await.unwrap();
        std::future::pending::<()>().await;
    })
    .await;
    let mut session = open_live_session_at(&url, &boot, None).await.unwrap();
    tokio::time::timeout(Duration::from_secs(5), session.next_event())
        .await
        .expect("the frame arrives")
        .expect("the turn completed");
    assert_eq!(session.checkpoint_at(), session.event_received_at());
    session.shutdown().await.unwrap();
    server.abort();
}
