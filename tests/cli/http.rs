//! The plain HTTP client the server tests ask with.

use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::mpsc;
use std::time::{Duration, Instant};

/// Fails at `deadline` however slowly the server answers, so one that never
/// finishes fails the test that asked rather than hanging the suite.
pub(super) fn try_http(addr: &str, request: &str, deadline: Instant) -> std::io::Result<String> {
    // Nothing left is a zero timeout, which each of these refuses as an error.
    let left = || deadline.saturating_duration_since(Instant::now());
    let addr = addr.parse().map_err(std::io::Error::other)?;
    let mut stream = TcpStream::connect_timeout(&addr, left())?;
    let mut unsent = request.as_bytes();
    while !unsent.is_empty() {
        stream.set_write_timeout(Some(left()))?;
        match stream.write(unsent)? {
            0 => return Err(std::io::ErrorKind::WriteZero.into()),
            sent => unsent = &unsent[sent..],
        }
    }
    let (mut response, mut chunk) = (Vec::new(), [0; 4096]);
    loop {
        stream.set_read_timeout(Some(left()))?;
        match stream.read(&mut chunk)? {
            0 => return String::from_utf8(response).map_err(std::io::Error::other),
            read => response.extend_from_slice(&chunk[..read]),
        }
    }
}

pub(super) fn http_request(addr: &str, request: &str) -> String {
    try_http(addr, request, Instant::now() + Duration::from_secs(30))
        .unwrap_or_else(|error| panic!("no answer from {addr}: {error}"))
}

/// What `try_http` says of `addr` with half a second to ask, or nothing when it
/// is still asking ten seconds later.
fn asked(addr: String, request: String) -> Option<std::io::Result<String>> {
    let (answer, answered) = mpsc::channel();
    std::thread::spawn(move || {
        let deadline = Instant::now() + Duration::from_millis(500);
        let _ = answer.send(try_http(&addr, &request, deadline));
    });
    answered.recv_timeout(Duration::from_secs(10)).ok()
}

/// A listener that accepts nothing answers a connect only while its backlog has
/// room, and a request larger than the socket buffers is never taken whole.
#[test]
fn a_stalled_listener_does_not_outlast_the_deadline() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    let request = "x".repeat(64 * 1024 * 1024);
    let written = asked(addr.to_string(), request).expect("the write ends at the deadline");
    assert!(written.is_err());

    let mut backlog = Vec::new();
    while let Ok(held) = TcpStream::connect_timeout(&addr, Duration::from_millis(200)) {
        backlog.push(held);
        assert!(backlog.len() < 20_000, "the backlog never filled");
    }
    let connected = asked(addr.to_string(), "GET / HTTP/1.1\r\n\r\n".to_owned())
        .expect("the connect ends at the deadline");
    assert!(connected.is_err());
}
