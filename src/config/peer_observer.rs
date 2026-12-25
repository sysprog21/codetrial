//! What the silent peer observer's audio storage needs from the environment:
//! the capture bound, and a directory only the server's user can read.
use std::path::{Component, Path};
use std::{fs, io};

/// The longest stretch the silent observer captures, shared by the startup
/// deadline check and the runtime bound so the two cannot drift apart.
pub const MAX_CAPTURE_SECONDS: u64 = 2 * 60 * 60;

pub(crate) const AUDIO_DIR_SERVED: &str = "CODETRIAL_PEER_AUDIO_DIR must be outside \
    CODETRIAL_WEB_DIR and its symlink targets, and every directory under CODETRIAL_WEB_DIR \
    must be readable to check that";

/// Creates `dir` private to the server's user, or reports that an existing one
/// is not: audio of candidates must not sit where other users can read it.
pub(crate) fn ensure_private_directory(dir: &Path) -> io::Result<()> {
    let mut builder = fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder.create(dir)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if fs::metadata(dir)?.permissions().mode() & 0o077 != 0 {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                "peer audio directory must be private (0700)",
            ));
        }
    }
    Ok(())
}

/// The static-file server runs as the same user as the private audio writer,
/// so filesystem mode bits cannot protect a directory beneath its web root.
pub fn peer_audio_storage_is_private(audio_dir: &Path, web_dir: &Path) -> bool {
    audio_dir
        .canonicalize()
        .is_ok_and(|audio| web_root_misses(web_dir, &audio))
}

/// Whether the web root would serve `audio_dir`, asked before the directory
/// is created so that a refused start leaves nothing on the disk.
///
/// Only an early answer. A path that cannot be resolved yet is not refused
/// here, so [`peer_audio_storage_is_private`] still decides once it exists.
pub(crate) fn planned_audio_storage_is_served(audio_dir: &Path, web_dir: &Path) -> bool {
    let Ok(planned) = std::path::absolute(audio_dir) else {
        return false;
    };
    planned
        .ancestors()
        .find_map(|existing| {
            let rest = planned.strip_prefix(existing).ok()?;
            Some((existing.canonicalize().ok()?, rest))
        })
        .is_some_and(|(existing, rest)| {
            rest.components()
                .all(|part| matches!(part, Component::Normal(_)))
                && !web_root_misses(web_dir, &existing.join(rest))
        })
}

/// Whether `audio`, a resolved path, is out of reach of everything under
/// `web_dir`.
fn web_root_misses(web_dir: &Path, audio: &Path) -> bool {
    match web_dir.canonicalize() {
        Ok(web) => !audio.starts_with(&web) && !symlink_reaches(&web, audio),
        Err(error) => error.kind() == std::io::ErrorKind::NotFound,
    }
}

/// A symlink under the web root whose target is the audio directory, or one of
/// its parents, would let the static server read the raw recordings through it.
/// What cannot be listed counts as such a link: the server still opens a path
/// inside a directory it may enter and not list.
fn symlink_reaches(dir: &Path, audio: &Path) -> bool {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return true;
    };
    entries.into_iter().any(|entry| {
        let Ok((path, kind)) = entry.and_then(|entry| Ok((entry.path(), entry.file_type()?)))
        else {
            return true;
        };
        if kind.is_symlink() {
            return path
                .canonicalize()
                .is_ok_and(|target| audio.starts_with(&target) || target.starts_with(audio));
        }
        kind.is_dir() && symlink_reaches(&path, audio)
    })
}
