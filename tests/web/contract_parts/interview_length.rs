// The tests of the interview length the page takes, a module of contract.rs
// rather than an included part so that `cargo fmt` formats it with the rest of
// the crate.

use super::*;

/// The clamp below is the fallback, not the authority. `token_duration_min`
/// also bounds the length by the recording cap, which is per deployment and
/// so cannot be pinned by a constant the way the range is: the only way the
/// page can know it is to be told, and the only way it stays told is to read
/// the answer rather than the request.
#[test]
fn browser_interview_takes_the_length_the_server_granted() {
    let interview = fs::read_to_string("web/interview.js").unwrap();

    assert!(
        interview.contains("applyGrantedDuration(connection.durationMin)"),
        "web/interview.js never reads the length /api/token granted"
    );

    // Ahead of `connectLiveKit`, because the replay's opening lifecycle event
    // writes the round split down and a split from the requested length would
    // be the first thing recorded.
    let applied = interview
        .find("applyGrantedDuration(connection.durationMin)")
        .expect("the call is asserted above");
    let connected = interview
        .find("connectLiveKit(connection, preflight, presenting)")
        .expect("the page joins the room");
    assert!(compact(&interview).contains(
        "awaitPromise.race([connectLiveKit(connection,preflight,presenting),startupFailed])"
    ));
    assert!(
        applied < connected,
        "the length is applied after the room is joined"
    );
}

/// `src/config.rs` owns the interview length and says the browser lobby mirrors
/// the range, which nothing checked. The two are not interchangeable: the
/// browser countdown and `run_room`'s server-side hard deadline are both built
/// from this number, so a lobby offering a length the server clamps gives the
/// candidate a timer that disagrees with the process that will actually end
/// their interview.
#[test]
fn browser_interview_duration_matches_the_server_clamp() {
    let interview = fs::read_to_string("web/interview.js").unwrap();
    let page = fs::read_to_string("web/index.html").unwrap();

    let clamp = call_arguments(
        &interview[interview.find("let durationMin = ").unwrap()..],
        "clamp(",
    );
    assert_eq!(
        clamp.len(),
        3,
        "clamp takes a value and two bounds: {clamp:?}"
    );

    let parsed = |value: &str| -> u32 {
        value
            .parse()
            .unwrap_or_else(|error| panic!("{value} is not a bound: {error}"))
    };
    assert_eq!(
        parsed(clamp[1]),
        MIN_DURATION_MIN,
        "web/interview.js clamps below the server minimum"
    );
    assert_eq!(
        parsed(clamp[2]),
        MAX_DURATION_MIN,
        "web/interview.js clamps above the server maximum"
    );

    // The fallback the query string gets when it names no usable duration: the
    // literal after the colon of `namedDuration ? clamp(...) : <fallback>`.
    let declaration = &interview[interview.find("let durationMin = ").unwrap()..];
    let fallback = declaration[..declaration.find(';').unwrap()]
        .rsplit(':')
        .next()
        .expect("the declaration falls back to a literal")
        .trim();
    assert_eq!(
        parsed(fallback),
        DEFAULT_DURATION_MIN,
        "web/interview.js falls back to a different default than the server"
    );

    // Every button the lobby offers has to be a length the server will honour,
    // or the candidate picks one number and is given another without being
    // told.
    let mut offered = Vec::new();
    for chunk in page.split("data-duration=\"").skip(1) {
        let value = chunk.split('"').next().expect("data-duration is quoted");
        let minutes: u32 = value
            .parse()
            .unwrap_or_else(|error| panic!("data-duration={value} is not a number: {error}"));
        assert!(
            (MIN_DURATION_MIN..=MAX_DURATION_MIN).contains(&minutes),
            "web/index.html offers {minutes} minutes, which the server clamps to \
             {MIN_DURATION_MIN}..={MAX_DURATION_MIN}"
        );
        offered.push(minutes);
    }
    assert!(!offered.is_empty(), "the lobby offers no durations at all");

    // The preselected button is what a candidate who touches nothing sees until
    // `/api/session` names the operator's default.
    let selected = page
        .split("duration-button selected\"")
        .nth(1)
        .expect("one duration button is preselected");
    assert_eq!(
        browser_number(selected, "data-duration=\"", '"'),
        DEFAULT_DURATION_MIN,
        "the preselected lobby duration is not the built-in default"
    );

    // The lobby derives its length from the checked difficulty, so the two
    // assertions above are only worth anything if exactly one box starts
    // checked: two would make the derived length ambiguous, and none would
    // leave `suggestedDuration` deciding from an empty set.
    //
    // What that box derives is checked in the browser rather than here, by "an
    // untouched lobby keeps the built-in length when the answer names none" in
    // tests/browser/lobby.test.js, which asserts that the length app.js renders
    // on an untouched lobby is the preselected one this test just pinned to
    // DEFAULT_DURATION_MIN. There is no longer a lobby-side literal to read:
    // app.js derives the length, so the constant reaches the candidate through
    // the markup. Restating the mapping here in Rust would be a second copy
    // that drifts: swapping which difficulty yields thirty keeps every number
    // inside the cap, so a hand-written mirror of the mapping went on passing
    // while the untouched default had moved.
    //
    // Each `<input>` start tag is read whole so the check does not care what
    // order its attributes are written in.
    let checked = page
        .split("<input")
        .skip(1)
        .map(|tag| &tag[..tag.find('>').unwrap_or(tag.len())])
        .filter(|tag| tag.contains("name=\"difficulty\"") && tag.contains("checked"))
        .count();
    assert_eq!(
        checked, 1,
        "exactly one difficulty starts checked, or the length it derives is ambiguous"
    );

    // The other half of this, that a suggested length is one a default
    // deployment can record to the end, is a `const` assertion beside the two
    // constants in src/config.rs and a rendered-attribute check in
    // tests/browser/lobby.test.js. Neither belongs here: one is a compile-time
    // relation and the other is what a browser paints.
}
