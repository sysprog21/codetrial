//! Startup rules for reciprocal practice, offered once its prerequisites exist.
use crate::config::{
    AUDIO_DIR_SERVED, MAX_CAPTURE_SECONDS, PeerConfig, google_api_keys, load_peer,
    planned_audio_storage_is_served, present,
};
use crate::gemini::{PeerObserverConfig, load_peer_observer};
use std::collections::BTreeMap;
use std::path::Path;

pub type PeerServices = Option<(PeerConfig, PeerObserverConfig)>;

/// Reciprocal practice needs GitHub sign-in for member identity and the Google
/// keys for the silent observer. Without either it is simply not offered, and
/// its own settings are not read: a server must not fail to start over a typo
/// in a value nothing reads.
///
/// Creates the audio directory where one is set, so it goes after every other
/// setting has been read.
pub fn peer_services(
    values: &BTreeMap<String, String>,
    oauth: bool,
    web_dir: &Path,
) -> Result<PeerServices, String> {
    if !oauth {
        return Ok(None);
    }
    if google_api_keys(values)?.is_empty() {
        return Ok(None);
    }

    // All of it before the observer, whose loading creates the audio directory:
    // a server about to refuse its settings leaves nothing on the disk.
    let peer = load_peer(values).map_err(|error| error.to_string())?;
    if u64::from(peer.hard_max_minutes) > MAX_CAPTURE_SECONDS / 60 {
        return Err("CODETRIAL_PEER_HARD_MAX_MINUTES must be at most 120 because the silent observer captures at most two hours".into());
    }
    if present(values, "CODETRIAL_PEER_AUDIO_DIR")
        .is_some_and(|dir| planned_audio_storage_is_served(Path::new(dir), web_dir))
    {
        return Err(AUDIO_DIR_SERVED.into());
    }
    let Some(observer) = load_peer_observer(values)? else {
        return Ok(None);
    };
    observer.validate_audio_storage(web_dir)?;
    Ok(Some((peer, observer)))
}
