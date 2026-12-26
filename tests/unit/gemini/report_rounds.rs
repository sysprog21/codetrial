//! The rounds the report tests here judge a report under.

/// The rounds a report is judged under, with the follow-ups released.
pub(super) fn rounds(behavioral_opened: bool) -> crate::agent::ReportRounds {
    crate::agent::ReportRounds {
        behavioral_opened,
        follow_up_release: crate::agent::FollowUpRelease::All,
        communication_evidence: crate::agent::CommunicationEvidence::Sufficient,
        editor_explanation: None,
    }
}
