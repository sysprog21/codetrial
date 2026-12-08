use super::{document_features, supported_version};
use crate::second_opinion::Failure;

#[test]
fn document_features_refuse_enabled_features_outside_the_pinned_boundary() {
    let safe = b"item_ids stable true\nshell_tool stable false\nunknown under development false\n";
    assert_eq!(document_features(safe), Ok(()));
    let refused = Err(Failure::Unavailable("unsupported codex features"));
    assert_eq!(
        document_features(b"item_ids stable true\nnew_tool stable true\n"),
        refused
    );
    assert_eq!(
        document_features(b"item_ids stable true\nshell_tool stable true\n"),
        refused
    );
    assert_eq!(document_features(b""), refused);
    assert_eq!(document_features(b"unexpected format"), refused);
    assert!(!supported_version(b"codex-cli 0.172.0\n"));
}
