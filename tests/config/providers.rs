//! Discovery takes a directory rather than reading the current one, so a test
//! can state exactly what is on disk. That is also the point of the argument:
//! two processes started from two directories used to build two different
//! pools.

use super::{provider_file, provider_fixture};

#[test]
fn providers_are_discovered_in_a_stable_order() {
    let dir = provider_fixture(
        "stable-order",
        &[
            // Deliberately not alphabetical on disk. `read_dir` order is
            // unspecified, and a pool assembled in a different order sends the
            // candidate and the agent to different LiveKit projects.
            (
                "codetrial.env.tokyo",
                &provider_file("wss://tokyo.example", "k3", "s3"),
            ),
            (
                "codetrial.env.eu",
                &provider_file("wss://eu.example", "k1", "s1"),
            ),
            (
                "codetrial.env.sydney",
                &provider_file("wss://sydney.example", "k2", "s2"),
            ),
            // Neither the operator's live config nor the checked-in template is
            // a secondary provider.
            (
                "codetrial.env.local",
                &provider_file("wss://local.example", "k0", "s0"),
            ),
            (
                "codetrial.env.example",
                &provider_file("wss://example.example", "k0", "s0"),
            ),
            ("unrelated.txt", "LIVEKIT_URL=wss://nope.example\n"),
        ],
    );

    let (providers, warnings) = codetrial::config::discover_providers(&dir, false);

    assert_eq!(
        providers.iter().map(|p| p.id.as_str()).collect::<Vec<_>>(),
        vec!["eu", "sydney", "tokyo"]
    );
    assert!(warnings.is_empty(), "{warnings:?}");
    // Quotes stripped, comments and blank lines ignored.
    assert_eq!(providers[0].url, "wss://eu.example");
    assert_eq!(providers[0].api_key, "k1");
    assert_eq!(providers[0].api_secret, "s1");
}

#[test]
fn a_broken_provider_file_is_skipped_rather_than_fatal() {
    let dir = provider_fixture(
        "broken-file",
        &[
            (
                "codetrial.env.good",
                &provider_file("wss://good.example", "k", "s"),
            ),
            // No secret: half a provider is not a provider.
            (
                "codetrial.env.partial",
                "LIVEKIT_URL=wss://partial.example\nLIVEKIT_API_KEY=k\n",
            ),
            // Not a URL this server knows how to reach.
            (
                "codetrial.env.scheme",
                &provider_file("ftp://bad.example", "k", "s"),
            ),
            // Scheme with nothing after it.
            ("codetrial.env.hostless", &provider_file("wss://", "k", "s")),
            ("codetrial.env.garbage", "this line has no equals sign\n"),
        ],
    );

    let (providers, warnings) = codetrial::config::discover_providers(&dir, false);

    // An optional extra project must not be able to stop the primary from
    // serving, so the good one still loads and the rest are reported.
    assert_eq!(
        providers.iter().map(|p| p.id.as_str()).collect::<Vec<_>>(),
        vec!["good"]
    );
    assert_eq!(warnings.len(), 4, "{warnings:?}");

    // Silently dropping one is what made a typo shrink the pool on one host and
    // not the other, so each has to name the file it came from.
    for id in ["partial", "scheme", "hostless", "garbage"] {
        assert!(
            warnings.iter().any(|warning| warning.contains(id)),
            "no warning names {id}: {warnings:?}"
        );
    }
}

/// A provider file that sets both Gemini key names loads with its list, and
/// the warning that the single key is ignored names the file it is about. Said
/// once per file, with the others, rather than printed bare from the parser on
/// every reading of every file and of the server's own settings.
#[test]
fn a_provider_file_with_both_key_names_says_which_one_it_ignored() {
    let both = format!(
        "{}GOOGLE_API_KEYS=listed\nGOOGLE_API_KEY=single\n",
        provider_file("wss://both.example", "k", "s")
    );
    let dir = provider_fixture("both-keys", &[("codetrial.env.both", &both)]);

    let (providers, warnings) = codetrial::config::discover_providers(&dir, false);

    assert_eq!(providers[0].google_api_keys, ["listed"]);
    assert_eq!(warnings.len(), 1, "{warnings:?}");
    assert!(
        warnings[0].contains("codetrial.env.both")
            && warnings[0].ends_with("GOOGLE_API_KEYS takes precedence over GOOGLE_API_KEY"),
        "{warnings:?}"
    );
}

/// Either key name alone is no overlap, so nothing is said about precedence.
#[test]
fn one_gemini_key_name_alone_says_nothing_about_precedence() {
    let values = |pairs: &[(&str, &str)]| {
        pairs
            .iter()
            .map(|(key, value)| (key.to_string(), value.to_string()))
            .collect::<std::collections::BTreeMap<_, _>>()
    };
    let overlap = codetrial::config::google_api_keys_overlap;
    assert_eq!(overlap(&values(&[("GOOGLE_API_KEYS", "listed")])), None);
    assert_eq!(overlap(&values(&[("GOOGLE_API_KEY", "single")])), None);
    assert!(
        overlap(&values(&[
            ("GOOGLE_API_KEYS", "listed"),
            ("GOOGLE_API_KEY", "single")
        ]))
        .is_some()
    );
}

/// Silence here is the failure mode the whole feature is trying to avoid: an
/// operator who believes a project is in the pool, and rooms that never reach
/// it. Anything named like a provider file that will not be loaded says so.
#[test]
fn a_file_that_looks_like_a_provider_but_cannot_be_one_says_so() {
    let dir = provider_fixture(
        "unusable-ids",
        &[
            (
                "codetrial.env.eu",
                &provider_file("wss://eu.example", "k", "s"),
            ),
            // GitHub-style names, including uppercase letters and dashes, are
            // valid provider ids. Ids are matched exactly, so no name here may
            // gain a case twin: a case-insensitive filesystem would fold the
            // two fixtures into one file and quietly test half of this.
            (
                "codetrial.env.ASIA",
                &provider_file("wss://upper.example", "k", "s"),
            ),
            // The ends of the length range, which is where an off-by-one lives.
            (
                "codetrial.env.a",
                &provider_file("wss://short.example", "k", "s"),
            ),
            (
                &format!("codetrial.env.{}", "b".repeat(39)),
                &provider_file("wss://long.example", "k", "s"),
            ),
            (
                &format!("codetrial.env.{}", "c".repeat(40)),
                &provider_file("wss://toolong.example", "k", "s"),
            ),
            (
                "codetrial.env.eu-west",
                &provider_file("wss://dashed.example", "k", "s"),
            ),
            (
                "codetrial.env.bochengC",
                &provider_file("wss://bocheng.example", "k", "s"),
            ),
            // Taken by the credentials from the environment.
            (
                "codetrial.env.primary",
                &provider_file("wss://clash.example", "k", "s"),
            ),
            // A dash may only sit between two alphanumerics.
            (
                "codetrial.env.bad--name",
                &provider_file("wss://bad.example", "k", "s"),
            ),
            (
                "codetrial.env.-eu",
                &provider_file("wss://lead.example", "k", "s"),
            ),
            (
                "codetrial.env.eu-",
                &provider_file("wss://trail.example", "k", "s"),
            ),
            (
                "codetrial.env.-",
                &provider_file("wss://dash.example", "k", "s"),
            ),
            // Outside the alphabet entirely. Without this the predicate could
            // accept anything and the rest of these fixtures would not notice.
            (
                "codetrial.env.eu_west",
                &provider_file("wss://under.example", "k", "s"),
            ),
            // Expected to be here, and not a provider.
            (
                "codetrial.env.local",
                &provider_file("wss://local.example", "k", "s"),
            ),
            (
                "codetrial.env.example",
                &provider_file("wss://tmpl.example", "k", "s"),
            ),
        ],
    );

    // A directory cannot be a provider file and must be reported.
    std::fs::create_dir(dir.join("codetrial.env.directory")).unwrap();

    let (providers, warnings) = codetrial::config::discover_providers(&dir, false);

    assert_eq!(
        providers.iter().map(|p| p.id.as_str()).collect::<Vec<_>>(),
        vec!["ASIA", "a", &"b".repeat(39), "bochengC", "eu", "eu-west"]
    );
    for named in [
        "primary",
        "bad--name",
        "-eu",
        "eu-",
        "eu_west",
        &"c".repeat(40),
        "directory",
    ] {
        assert!(
            warnings.iter().any(|warning| warning.contains(named)),
            "no warning names {named}: {warnings:?}"
        );
    }

    // `local` and `example` belong here, so they are not noise. The bare `-` is
    // counted here but not named above: asserting a warning contains "-" would
    // pass on any of them, since the fixture path itself has dashes.
    assert_eq!(warnings.len(), 8, "{warnings:?}");
}

/// A symlink is never followed, so it has to be reported rather than dropped.
#[cfg(unix)]
#[test]
fn a_provider_symlink_is_not_followed() {
    let dir = provider_fixture("provider-symlink", &[]);
    let target = dir.join("target");
    std::fs::write(
        &target,
        provider_file("wss://linked.example", "key", "secret"),
    )
    .unwrap();
    std::os::unix::fs::symlink(&target, dir.join("codetrial.env.link")).unwrap();
    let (providers, warnings) = codetrial::config::discover_providers(&dir, false);
    assert!(providers.is_empty(), "a symlink must not be read");
    assert_eq!(warnings.len(), 1);
    assert!(warnings[0].contains("link"));
}

/// Needs a directory of its own: on a case-insensitive filesystem
/// `codetrial.env.PRIMARY` and `codetrial.env.primary` are one file, so putting
/// both in the fixture above would silently test one of them.
#[test]
fn the_primary_id_is_reserved_whatever_the_casing() {
    for spelling in ["PRIMARY", "Primary", "pRiMaRy"] {
        let dir = provider_fixture(
            &format!("reserved-{spelling}"),
            &[(
                &format!("codetrial.env.{spelling}"),
                &provider_file("wss://clash.example", "k", "s"),
            )],
        );
        let (providers, warnings) = codetrial::config::discover_providers(&dir, false);
        assert!(providers.is_empty(), "{spelling} was loaded: {providers:?}");
        assert!(
            warnings.iter().any(|warning| warning.contains(spelling)),
            "no warning names {spelling}: {warnings:?}"
        );
    }
}

/// A server with no config directory has no extra projects, and says nothing.
/// One whose directory is there and cannot be listed may have some, so an
/// operator is told the pool may be short.
#[test]
fn a_directory_that_cannot_be_listed_is_reported_and_a_missing_one_is_not() {
    let dir = provider_fixture("unlisted", &[("not-a-directory", "")]);
    let (providers, warnings) =
        codetrial::config::discover_providers(&dir.join("no-such-directory"), false);
    assert!(providers.is_empty() && warnings.is_empty(), "{warnings:?}");

    let (providers, warnings) =
        codetrial::config::discover_providers(&dir.join("not-a-directory"), false);
    assert!(providers.is_empty());
    assert_eq!(warnings.len(), 1, "{warnings:?}");
    assert!(warnings[0].contains("not-a-directory"), "{warnings:?}");
}
