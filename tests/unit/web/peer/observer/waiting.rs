//! The observer's wait in the room, from its join to the first round.

use super::*;
use livekit_protocol::DisconnectReason;

/// A stored session whose first round has not started.
fn lobby() -> (Arc<Accounts>, Session) {
    let (accounts, mut session) = fixture();
    session.rounds.clear();
    session.expires_at = i64::MAX / 2;
    accounts.with(|c| peer::save(c, &session)).unwrap();
    (Arc::new(accounts), session)
}

/// A room lost before the round starts has to end the observer: its join is
/// still recorded as ready, and a start that trusts it runs the round with
/// nobody listening.
#[tokio::test]
async fn a_room_lost_before_the_round_ends_the_wait() {
    let (accounts, session) = lobby();
    let (_stop, mut stopped) = watch::channel(false);
    let (room, mut events) = mpsc::unbounded_channel();
    room.send(RoomEvent::Disconnected {
        reason: DisconnectReason::UnknownReason,
    })
    .unwrap();
    let waited = tokio::time::timeout(
        Duration::from_secs(10),
        await_round(&accounts, &session.id, &mut stopped, &mut events),
    )
    .await
    .expect("the wait ends with the room");
    assert_eq!(waited.err(), Some("observer_disconnected"));

    // The channel closing without a word is the same loss.
    drop(room);
    let waited = tokio::time::timeout(
        Duration::from_secs(10),
        await_round(&accounts, &session.id, &mut stopped, &mut events),
    )
    .await
    .expect("the wait ends with the channel");
    assert_eq!(waited.err(), Some("observer_disconnected"));
}

/// Anything else the room says while waiting changes nothing.
#[tokio::test]
async fn other_room_events_do_not_end_the_wait() {
    let (accounts, mut session) = lobby();
    let (_stop, mut stopped) = watch::channel(false);
    let (room, mut events) = mpsc::unbounded_channel();
    for _ in 0..3 {
        room.send(RoomEvent::Reconnected).unwrap();
    }
    let store = Arc::clone(&accounts);
    let id = session.id.clone();
    let begin = async move {
        tokio::time::sleep(Duration::from_millis(50)).await;
        session.status = "active".into();
        session.current_round = Some(0);
        let mut round = active_round();
        round.deadline = Some(i64::MAX / 2);
        session.rounds = vec![round];
        store.with(|c| peer::save(c, &session)).unwrap();
    };
    let (waited, ()) = tokio::join!(
        tokio::time::timeout(
            Duration::from_secs(10),
            await_round(&accounts, &id, &mut stopped, &mut events),
        ),
        begin
    );
    assert_eq!(waited.unwrap().unwrap().current_round, Some(0));
}

/// Leaving a lost room can take seconds, and a second start in that time reads
/// what the join last said. It has to read the loss, or it starts the clock.
#[tokio::test]
async fn a_lost_room_is_told_before_the_observer_leaves_it() {
    let (accounts, session) = lobby();
    let (_stop, mut stopped) = watch::channel(false);
    let (ready, joined) = watch::channel(None);
    let (room, mut events) = mpsc::unbounded_channel();
    drop(room);
    let waited = tokio::time::timeout(
        Duration::from_secs(10),
        stay_ready(&accounts, &session.id, &mut stopped, &mut events, &ready),
    )
    .await
    .expect("the wait ends with the room");
    assert_eq!(waited.err(), Some("observer_disconnected"));
    assert_eq!(*joined.borrow(), Some(Err("observer_disconnected")));
}

/// Keeps the database busy until the sender is dropped.
fn hold_store(
    accounts: &Arc<Accounts>,
) -> (std::sync::mpsc::Sender<()>, std::thread::JoinHandle<()>) {
    let (held, holding) = std::sync::mpsc::channel();
    let (release, released) = std::sync::mpsc::channel::<()>();
    let store = Arc::clone(accounts);
    let holder = std::thread::spawn(move || {
        store
            .with(|_| {
                held.send(()).unwrap();
                let _ = released.recv();
                Ok(())
            })
            .unwrap();
    });
    holding.recv().unwrap();
    (release, holder)
}

/// Leaves only the first member's confirmation between `session` and a round.
fn ready_to_start(session: &mut peer::Session) {
    for member in &mut session.members {
        member.entered_at = Some(102);
    }
    session.ready = [true; 2];
    session.observer_consented = [true; 2];
    session.start_confirmed[1] = true;
}

/// The session read can wait on the database, and a room lost meanwhile is told
/// without waiting for it: until then another start trusts the join.
#[tokio::test]
async fn a_room_lost_while_the_session_is_read_is_told_at_once() {
    let (accounts, session) = lobby();
    let (release, holder) = hold_store(&accounts);
    let (_stop, mut stopped) = watch::channel(false);
    let (ready, _joined) = watch::channel(None);
    let (room, mut events) = mpsc::unbounded_channel();
    drop(room);
    let waited = tokio::time::timeout(
        Duration::from_secs(5),
        stay_ready(&accounts, &session.id, &mut stopped, &mut events, &ready),
    )
    .await;
    drop(release);
    holder.join().unwrap();
    let waited = waited.expect("the loss is told while the read waits");
    assert_eq!(waited.err(), Some("observer_disconnected"));
}

/// The observer can leave between the join a start waited for and the start
/// itself, and only an observer still in the room starts the clock.
#[tokio::test]
async fn a_start_is_refused_once_the_observer_has_left() {
    let (accounts, mut session) = lobby();
    ready_to_start(&mut session);
    accounts.with(|c| peer::save(c, &session)).unwrap();
    let body = json!({"expectedVersion": session.version, "observerConsent": true});
    let observers = PeerObservers::default();
    let start = || {
        crate::web::peer::start::commit(
            &accounts,
            Some(&observers),
            &session.id,
            session.members[0].user_id,
            &body,
            103,
        )
        .unwrap()
    };
    assert_eq!(start().unwrap_err(), "observer_unavailable");
    let outcome = resident(&observers, &session.id, Some(Ok(())));
    outcome.send(Some(Err("observer_disconnected"))).unwrap();
    assert_eq!(start().unwrap_err(), "observer_disconnected");
    let stored = accounts.with(|c| peer::load(c, &session.id)).unwrap();
    assert!(stored.unwrap().rounds.is_empty(), "no round was started");

    outcome.send(Some(Ok(()))).unwrap();
    assert!(start().unwrap()["currentRound"].is_object());
}

/// The state of a server with peer practice on, no accounts and one project.
fn app_state(
    observer: crate::gemini::PeerObserverConfig,
    provider: Provider,
) -> crate::web::AppState {
    use crate::web::TokenRateLimit;
    let mut config = crate::web::tests::web_config();
    config.peer = Some(crate::config::PeerConfig::default());
    config.peer_observer = Some(observer);
    config.pool.providers.push(provider);
    crate::web::AppState {
        config: Arc::new(config),
        web_dir_exists: false,
        accounts: None,
        login: None,
        dispatcher: None,
        setup: None,
        recorder: None,
        token_limit: TokenRateLimit::with_limit(1),
        guest_token_limit: TokenRateLimit::with_limit(1),
        document_limit: TokenRateLimit::with_limit(1),
        document_slots: Arc::new(tokio::sync::Semaphore::new(1)),
        document_keys: None,
        release_limit: TokenRateLimit::with_limit(1),
        background: Arc::default(),
        login_limit: TokenRateLimit::with_limit(1),
        replay_limit: TokenRateLimit::with_limit(1),
        report_saves: Default::default(),
        read_limit: TokenRateLimit::with_limit(1),
        peer_limit: TokenRateLimit::with_limit(1),
        peer_snapshot_limit: TokenRateLimit::with_limit(1),
        peer_observers: Arc::default(),
        provider_counter: Arc::default(),
        provider_quota: crate::web::pool::ProviderQuota::new(false),
        room_authorizations: Arc::default(),
        latest_release: Default::default(),
    }
}

/// The route waits for the observer and then for the database, and an observer
/// that leaves during the second wait must not get a round started without it.
#[tokio::test]
async fn the_start_route_refuses_an_observer_that_left_after_joining() {
    let (accounts, mut session) = lobby();
    let (_, _, config, provider) = start_fixture();
    ready_to_start(&mut session);
    session.provider_id = Some(provider.id.clone());
    accounts.with(|c| peer::save(c, &session)).unwrap();
    let state = app_state(config, provider);
    let observer = resident(&state.peer_observers, &session.id, None);
    let start = tokio::spawn(crate::web::peer::start::handle(
        state.clone(),
        Arc::clone(&accounts),
        session.id.clone(),
        session.members[0].user_id,
        json!({"expectedVersion": session.version, "observerConsent": true}),
    ));

    // The route holds a second receiver exactly while it waits for the join.
    let waiting = async |receivers| {
        tokio::time::timeout(Duration::from_secs(10), async {
            while observer.receiver_count() != receivers {
                tokio::time::sleep(Duration::from_millis(1)).await;
            }
        })
        .await
        .expect("the route reaches the observer");
    };
    waiting(2).await;
    let (release, holder) = hold_store(&accounts);
    observer.send(Some(Ok(()))).unwrap();
    waiting(1).await;
    observer.send(Some(Err("observer_disconnected"))).unwrap();
    drop(release);
    holder.join().unwrap();

    let response = start.await.unwrap();
    assert_eq!(response.status(), 503);
    let body = axum::body::to_bytes(response.into_body(), 1024)
        .await
        .unwrap();
    let body: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(body["code"], "observer_disconnected");
    let stored = accounts.with(|c| peer::load(c, &session.id)).unwrap();
    assert!(stored.unwrap().rounds.is_empty(), "no round was started");
}
