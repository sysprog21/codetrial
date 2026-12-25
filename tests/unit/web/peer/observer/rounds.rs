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
