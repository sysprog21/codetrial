//! Which round a chunk of speech is credited to.

use super::*;

/// The observer refreshes its session every two seconds, so a chunk can arrive
/// after the swap and before the observer has seen it.
#[tokio::test]
async fn a_chunk_is_placed_by_the_rounds_stored_when_it_arrives() {
    let (mut observation, _, server) = observation_with_provider().await;
    let mut swapped = two_rounds(observation.session.clone());
    swapped.rounds[1].started_at = Some(1006);
    observation
        .accounts
        .with(|c| peer::save(c, &swapped))
        .unwrap();
    for (elapsed_ms, expected) in [(5000, None), (7000, Some(1)), (1000, Some(0))] {
        let mut jobs = Jobs::new();
        observation
            .chunk(speech(1, elapsed_ms, capture::SAMPLE_RATE * 2), &mut jobs)
            .await;
        let segment = jobs.join_next().await.unwrap().unwrap().unwrap();
        assert_eq!(segment.round_index, expected, "{elapsed_ms} ms");
    }
    assert!(!observation.incomplete);
    server.abort();
}

/// Capture rarely starts on a whole second, and a chunk can begin in one second
/// and end in the next. The fractions carry before either end is cut to a
/// second, or speech just past a round boundary lands in the round before it.
#[tokio::test]
async fn a_chunk_carries_fractions_of_a_second_into_its_times() {
    let (mut observation, _, server) = observation_with_provider().await;
    observation.origin_millis = 1_005_900;
    let mut swapped = two_rounds(observation.session.clone());
    swapped.rounds[1].started_at = Some(1006);
    observation
        .accounts
        .with(|c| peer::save(c, &swapped))
        .unwrap();
    let mut jobs = Jobs::new();
    observation
        .chunk(speech(1, 200, capture::SAMPLE_RATE * 95 / 100), &mut jobs)
        .await;
    let segment = jobs.join_next().await.unwrap().unwrap().unwrap();
    assert_eq!((segment.started_at, segment.ended_at), (1006, 1007));
    assert_eq!(segment.round_index, Some(1));
    server.abort();
}

/// The next round starts where such a chunk stops, so none of it was said
/// there.
#[tokio::test]
async fn a_chunk_that_ends_as_a_round_begins_belongs_to_the_one_before() {
    let (mut observation, _, server) = observation_with_provider().await;
    let mut swapped = two_rounds(observation.session.clone());
    swapped.rounds[1].started_at = Some(1006);
    observation
        .accounts
        .with(|c| peer::save(c, &swapped))
        .unwrap();
    for (samples, expected) in [(800, Some(0)), (801, None)] {
        let mut jobs = Jobs::new();
        observation
            .chunk(
                speech(1, 5200, capture::SAMPLE_RATE * samples / 1000),
                &mut jobs,
            )
            .await;
        let segment = jobs.join_next().await.unwrap().unwrap().unwrap();
        assert_eq!(segment.ended_at, 1006);
        assert_eq!(segment.round_index, expected, "{samples} ms");
    }
    server.abort();
}

/// Words whose round cannot be read are kept, under no round, rather than
/// credited to the one last seen.
#[tokio::test]
async fn a_chunk_whose_rounds_cannot_be_read_belongs_to_none() {
    let (mut observation, _, server) = observation_with_provider().await;
    observation
        .accounts
        .with(|c| c.execute("UPDATE peer_rounds SET state_json='unreadable'", []))
        .unwrap();
    let mut jobs = Jobs::new();
    observation.chunk(speech(1, 0, 160), &mut jobs).await;
    let segment = jobs.join_next().await.unwrap().unwrap().unwrap();
    assert_eq!(segment.round_index, None);
    assert!(observation.incomplete);
    server.abort();
}
