use super::*;

/// The URL check accepts a port written with leading zeros, so the comparison
/// has to read ports as numbers or one project counts as two.
#[test]
fn a_port_is_compared_by_its_value_not_its_spelling() {
    assert!(livekit_host_is_csp_safe("host.example:0443"));

    // A sign parses as part of a number, but no URL parser takes it in a port.
    assert!(!livekit_host_is_csp_safe("host.example:+443"));
    assert!(validate_template_base_url("https://host.example:+443").is_err());
    for (left, right, same) in [
        ("wss://host.example", "https://host.example:443", true),
        ("wss://host.example", "wss://host.example:0443", true),
        ("ws://host.example:07880", "http://host.example:7880", true),
        ("ws://host.example", "wss://host.example", false),
        ("wss://host.example", "wss://host.example:+443", false),
        ("wss://host.example:7880", "wss://host.example:7881", false),
    ] {
        assert_eq!(same_livekit_project(left, right), same, "{left} {right}");
    }
}
