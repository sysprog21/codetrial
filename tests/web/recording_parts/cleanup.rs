#[tokio::test]
async fn cleanup_recovery_takes_priority_over_delivery() {
    let (base, server, path, client, cookie) = recorded_server("cleanup-recovery").await;
    let interview = start_interview(&client, &base, &cookie).await;
    insert_recording(&path, "rec-mine", &interview, "cleanup_failed");
    run(
        &path,
        "UPDATE recordings SET error = 'drive_failed', delete_error = 'cleanup_failed',
             expires_at = 99999999999 WHERE id = 'rec-mine'",
        [],
    );
    let read = async |route: String| {
        get(&client, &format!("{base}/api/{route}"), &cookie)
            .await
            .json::<Value>()
            .await
            .unwrap()
    };
    for route in [
        "recordings/rec-mine".to_owned(),
        format!("interviews/{interview}/recording"),
    ] {
        let body = read(route).await;
        assert_eq!(body["error"], "cleanup_failed");
        assert_eq!(body["recovery"], "delete_by_hand");
    }
    let list = read("recordings".to_owned()).await;
    assert_eq!(list["recordings"][0]["error"], "cleanup_failed");
    run(
        &path,
        "UPDATE recordings SET state = 'deleted', deleted_at = 20, expires_at = NULL,
             room_name = NULL, recipient_email = NULL WHERE id = 'rec-mine'",
        [],
    );
    for expected in ["cleanup_failed", "drive_failed"] {
        if expected == "drive_failed" {
            run(
                &path,
                "UPDATE recordings SET delete_error = NULL WHERE id = 'rec-mine'",
                [],
            );
        }
        let status = read(format!("interviews/{interview}/recording")).await;
        assert_eq!(status["error"], expected);
        assert!(status["recovery"].is_null());
    }
    server.shutdown().await;
    remove_database(path).await;
}
