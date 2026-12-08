//! What one hint call did, and how the ledger records it: given, held back and
//! why, or asked for with the ladder spent.

use super::{EvidenceLedger, ObservationFamily, Provenance};

/// Why a requested rung was not given.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum HeldBack {
    Held,
    KeyStep,
}

impl HeldBack {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Held => "held",
            Self::KeyStep => "key_step",
        }
    }
}

/// What one `log_hint` call did, as the evidence ledger records it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum HintOutcome {
    Given,
    Withheld(HeldBack),
    /// No reason: the debrief already shows every rung given.
    LadderUsed,
}

impl HintOutcome {
    pub(crate) fn reason(self) -> Option<&'static str> {
        match self {
            Self::Withheld(held) => Some(held.as_str()),
            Self::Given | Self::LadderUsed => None,
        }
    }
}

impl EvidenceLedger {
    pub(crate) fn record_hint(
        &mut self,
        receipt_timestamp_ms: u64,
        requested: bool,
        outcome: HintOutcome,
    ) {
        let delivered = outcome == HintOutcome::Given;
        if requested {
            self.record_sequence("hint_request");
            self.hints.requested += 1;
        } else {
            self.hints.volunteered += 1;
        }
        if delivered {
            self.hints.current_level += u32::from(requested);
            self.hints.last_hint_sequence = Some(self.next_sequence);
        } else {
            self.hints.withheld += 1;
        }
        self.append(
            ObservationFamily::Hint,
            Provenance::ServerObservation,
            None,
            receipt_timestamp_ms,
            serde_json::json!({
                "requested": requested,
                "delivered": delivered,
                "reason": outcome.reason(),
                "level": self.hints.current_level,
            }),
        );
    }
}
