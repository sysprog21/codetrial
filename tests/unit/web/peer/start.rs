use super::*;
use crate::accounts::fixture::{memory_accounts, paired_session};
use serde_json::json;

fn session() -> peer::Session {
    let mut session = paired_session(&memory_accounts());
    for member in &mut session.members {
        member.entered_at = Some(102);
        member.ready = true;
    }
    session.provider_id = Some("primary".into());
    session
}

#[test]
fn preparing_both_consents_does_not_start_the_clock_before_the_observer_joins() {
    let mut s = session();
    let version = s.version;
    let first = prepare(
        &mut s,
        0,
        &json!({"expectedVersion":version,"observerConsent":true}),
    )
    .unwrap();
    assert!(!first.consented);
    assert_eq!(first.version, version + 1);
    let second = prepare(
        &mut s,
        1,
        &json!({"expectedVersion":first.version,"observerConsent":true}),
    )
    .unwrap();
    assert!(second.consented);
    assert_eq!(second.version, version + 2);
    assert_eq!(second.provider.as_deref(), Some("primary"));
    assert!(s.current_round.is_none());
    assert!(s.hard_deadline.is_none());
    assert!(s.rounds.is_empty());
    assert_eq!(s.observer_consented, [true, true]);
}

#[test]
fn prestart_refuses_stale_or_absent_consent_and_unready_members_without_granting_consent() {
    let mut s = session();
    let version = s.version;
    assert_eq!(
        prepare(&mut s, 0, &json!({"expectedVersion":version})).err(),
        Some("observer_consent_required")
    );
    assert_eq!(
        prepare(
            &mut s,
            0,
            &json!({"expectedVersion":version+1,"observerConsent":true})
        )
        .err(),
        Some("version_conflict")
    );
    s.members[1].ready = false;
    assert_eq!(
        prepare(
            &mut s,
            0,
            &json!({"expectedVersion":version,"observerConsent":true})
        )
        .err(),
        Some("waiting_for_partner")
    );
    assert_eq!(s.observer_consented, [false, false]);
    assert_eq!(s.version, version);
}
