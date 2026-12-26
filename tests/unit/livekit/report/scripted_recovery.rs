/// Drives a recovery wait from a script of events, each sent after its delay.
async fn scripted_recovery(
    script: Vec<(u64, RecoveryEvent)>,
    generation: impl std::future::Future<Output = GeneratedReport>,
    readiness: Readiness,
) -> (Option<GeneratedReport>, Vec<RecoveryNotice>) {
    let (result, notices, _) = timed_scripted_recovery(script, generation, readiness).await;
    (result, notices)
}

async fn timed_scripted_recovery(
    script: Vec<(u64, RecoveryEvent)>,
    generation: impl std::future::Future<Output = GeneratedReport>,
    readiness: Readiness,
) -> (Option<GeneratedReport>, Vec<RecoveryNotice>, Duration) {
    let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
    let mut fixture = RecoveryFixture::new(rx);
    let started = tokio::time::Instant::now();
    let sender = async move {
        for (delay, event) in script {
            tokio::time::sleep(std::time::Duration::from_secs(delay)).await;
            let _ = tx.send(event);
        }
        tx
    };
    // The sender can finish later than the holder and hide an early return.
    let ((result, returned_at), _tx) = tokio::join!(
        async {
            let result = recover_report(
                &mut fixture,
                None,
                generation,
                REPORT_RECOVERY_WINDOW,
                std::time::Duration::ZERO,
                tokio::time::Instant::now(),
                move || readiness,
            )
            .await;
            (result, started.elapsed())
        },
        sender,
    );
    (result, fixture.1, returned_at)
}

#[tokio::test(start_paused = true)]
async fn a_late_rejoin_fits_the_browser_report_wait() {
    let generation = async {
        tokio::time::sleep(Duration::from_secs(124)).await;
        Ok(Ok(serde_json::json!({"result": "complete"})))
    };
    let (result, notices, returned_at) = timed_scripted_recovery(
        vec![
            (0, RecoveryEvent::Retry),
            (123, RecoveryEvent::Away),
            (29, RecoveryEvent::Back),
        ],
        generation,
        Readiness::Ready,
    )
    .await;
    assert_eq!(result.unwrap().unwrap().unwrap()["result"], "complete");
    assert_eq!(notices, [RecoveryNotice::Accepted]);
    assert_eq!(returned_at, Duration::from_secs(152));
    let limits: serde_json::Value =
        serde_json::from_str(include_str!("../../../fixtures/report-recovery.json")).unwrap();
    let browser_wait = Duration::from_secs(limits["retryWaitSeconds"].as_u64().unwrap());
    let delivery = DELIVERY_WAIT * u32::try_from(DELIVERY_ATTEMPTS).unwrap();
    assert!(
        browser_wait > returned_at + delivery,
        "browser wait {browser_wait:?} must cover holder return {returned_at:?} and delivery {delivery:?}"
    );
}

/// A room whose roster has already dropped the candidate while the event that
/// says so is still unread, until their return is read.
struct RosterAhead(RecoveryFixture);

impl RecoveryRoom for RosterAhead {
    fn candidate_present(&self) -> bool {
        self.0.candidate_present()
    }

    async fn next(&mut self) -> RecoveryEvent {
        let event = self.0.next().await;
        if event == RecoveryEvent::Back {
            self.0.3 = true;
        }
        event
    }

    async fn notify(&mut self, notice: RecoveryNotice) {
        self.0.notify(notice).await;
    }

    async fn publish(
        &mut self,
        packet: DataPacket,
    ) -> Result<bool, Box<dyn std::error::Error + Send + Sync>> {
        self.0.publish(packet).await
    }
}

/// A regeneration can finish before the candidate's departure is read. The
/// report still waits for them, since a report sent to an empty room is sent
/// once and lost.
#[tokio::test(start_paused = true)]
async fn a_report_finished_before_the_departure_is_read_waits_for_the_rejoin() {
    for rejoins in [true, false] {
        let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
        tx.send(RecoveryEvent::Retry).unwrap();
        let mut room = RosterAhead(RecoveryFixture::new(rx));
        room.0.3 = false;
        let started = tokio::time::Instant::now();
        let ((result, returned_at), _tx) = tokio::join!(
            async {
                let result = recover_report(
                    &mut room,
                    None,
                    async { Ok(Ok(serde_json::json!({"result": "complete"}))) },
                    REPORT_RECOVERY_WINDOW,
                    Duration::ZERO,
                    started,
                    || Readiness::Ready,
                )
                .await;
                (result, started.elapsed())
            },
            async move {
                tokio::time::sleep(Duration::from_secs(19)).await;
                if rejoins {
                    tx.send(RecoveryEvent::Away).unwrap();
                    tx.send(RecoveryEvent::Back).unwrap();
                }
                tx
            },
        );
        if rejoins {
            assert_eq!(result.unwrap().unwrap().unwrap()["result"], "complete");
            assert_eq!(returned_at, Duration::from_secs(19));
        } else {
            assert!(result.is_none());
            assert_eq!(returned_at, REJOIN_GRACE);
        }
    }
}

/// A retry read during a republish is handed back after the departure that
/// followed it was consumed there. It is no proof the candidate is still in the
/// room, so an early one leaves only the rejoin grace.
#[tokio::test(start_paused = true)]
async fn a_retry_from_a_candidate_since_gone_keeps_the_rejoin_grace() {
    let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
    tx.send(RecoveryEvent::Back).unwrap();
    tx.send(RecoveryEvent::Retry).unwrap();
    let mut fixture = RecoveryFixture::new(rx);
    fixture.4 = false;
    fixture.5 = Some(false);
    let started = tokio::time::Instant::now();
    let result = recover_report(
        &mut fixture,
        Some(super::super::browser_packet(
            TOPIC_REPORT,
            &serde_json::json!({}),
        )),
        async { Ok(Ok(serde_json::json!({}))) },
        REPORT_RECOVERY_WINDOW,
        REPORT_RETRY_COOLDOWN,
        started,
        || Readiness::Ready,
    )
    .await;
    assert!(result.is_none());
    assert_eq!(fixture.1, [RecoveryNotice::Early(REPORT_RETRY_COOLDOWN)]);
    assert_eq!(started.elapsed(), REJOIN_GRACE);
    drop(tx);
}
