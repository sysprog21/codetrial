use super::*;

/// A restart keeps where the interview runs, this window or the browser, which
/// the launch being replaced already learned, and waits for the new server's
/// ready line.
#[test]
fn a_restart_keeps_where_the_interview_runs_and_waits_for_the_new_server() {
    let waiting = |webrtc| {
        Restart::Now(Phase::Starting {
            server_ready: false,
            webrtc: Some(webrtc),
            tab_open: !webrtc,
        })
    };
    assert_eq!(Phase::Serving.restart_request(), waiting(true));
    assert_eq!(Phase::InBrowser.restart_request(), waiting(false));
}

/// A server that is ready but has not heard whether this web view has WebRTC
/// prints its request once, and has stopped admitting interviews: the request
/// is kept for when the phase is settled, not dropped.
#[test]
fn a_restart_asked_while_the_phase_is_unsettled_is_kept_for_later() {
    let starting = Phase::Starting {
        server_ready: true,
        webrtc: None,
        tab_open: false,
    };
    assert_eq!(starting.restart_request(), Restart::WhenServing);
}

/// With no server running, there is nothing to start again.
#[test]
fn a_restart_asked_after_the_server_failed_is_ignored() {
    assert_eq!(Phase::Failed.restart_request(), Restart::Never);
}

/// The whole of what `open_server` and `restart` decide from, as the app has it
/// when the server is ready and the starting page has yet to report.
fn ready_shell() -> Shell {
    let shell = Shell::new();
    *shell.phase.lock().unwrap() = Phase::Starting {
        server_ready: true,
        webrtc: None,
        tab_open: false,
    };
    shell
}

fn report_webrtc(shell: &Shell) {
    let mut phase = shell.phase.lock().unwrap();
    if let Phase::Starting { webrtc, .. } = &mut *phase {
        *webrtc = Some(true);
    }
}

/// The request kept while the phase was unsettled is what settling it comes
/// to, once: the server behind it admits nothing more, so showing it would
/// leave the person on a lobby that refuses every interview.
#[test]
fn a_kept_restart_is_done_once_the_phase_settles() {
    let shell = ready_shell();
    assert!(!shell.take_restart(), "not before the phase is settled");
    assert_eq!(shell.settle(), None);

    report_webrtc(&shell);
    assert_eq!(shell.settle(), Some(Settled::Restart));
    assert!(shell.take_restart());

    if let Phase::Starting { server_ready, .. } = &mut *shell.phase.lock().unwrap() {
        *server_ready = true;
    }
    assert_eq!(shell.settle(), Some(Settled::Show(Show::Window)));
}

/// Without a request, settling shows the server, and one made then is done at
/// once.
#[test]
fn a_server_not_asking_to_be_restarted_is_shown() {
    let shell = ready_shell();
    report_webrtc(&shell);
    assert_eq!(shell.settle(), Some(Settled::Show(Show::Window)));
    assert_eq!(shell.settle(), None, "shown once");
    assert!(shell.take_restart());
}

/// A quit decided while the old server was stopping starts no new one.
#[test]
fn a_quit_during_a_restart_starts_no_new_server() {
    for (close, starts) in [
        (Close::Open, true),
        (Close::Asking, true),
        (Close::Quitting, false),
    ] {
        let shell = Shell::new();
        *shell.close.lock().unwrap() = close;
        let mut started = false;
        shell.relaunch(|| started = true);
        assert_eq!(started, starts);
    }
}

/// The first launch without WebRTC opens a tab on the server in the browser. A
/// restart from there does not open another: the person saved from a tab on
/// the same port, and the new server answers in that one.
#[test]
fn a_restart_in_the_browser_opens_no_second_tab() {
    let ready = |phase| match phase {
        Phase::Starting {
            webrtc, tab_open, ..
        } => Phase::Starting {
            server_ready: true,
            webrtc,
            tab_open,
        },
        other => other,
    };
    let first = ready(Phase::Starting {
        server_ready: false,
        webrtc: Some(false),
        tab_open: false,
    });
    assert_eq!(
        first.settle(),
        Some((Phase::InBrowser, Show::Browser { open_tab: true }))
    );

    let Restart::Now(restarted) = Phase::InBrowser.restart_request() else {
        panic!("a server shown in the browser is restarted at once");
    };
    assert_eq!(
        restarted.settle(),
        None,
        "not before the new server is ready"
    );
    assert_eq!(
        ready(restarted).settle(),
        Some((Phase::InBrowser, Show::Browser { open_tab: false }))
    );

    let Restart::Now(restarted) = Phase::Serving.restart_request() else {
        panic!("a server shown in this window is restarted at once");
    };
    assert_eq!(
        ready(restarted).settle(),
        Some((Phase::Serving, Show::Window))
    );
}
