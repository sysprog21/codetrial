//! The Codex CLI renews its login by renaming a sibling file over auth.json.
//! Only its dedicated credential directory needs a persistent writable mount.

use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};

const INVALID_STORE: &str = "invalid dedicated Codex login directory";

pub(super) fn login_dir(
    value: Option<&OsStr>,
    config_path: Option<&Path>,
) -> Result<PathBuf, &'static str> {
    let dir = value.map(Path::new).ok_or("no CODETRIAL_CODEX_HOME")?;
    if !dir.is_absolute() || !std::fs::symlink_metadata(dir).is_ok_and(|entry| entry.is_dir()) {
        return Err(INVALID_STORE);
    }
    let home = std::env::var_os("HOME").map(PathBuf::from);
    let cwd = std::env::current_dir().map_err(|_| "unresolved working directory")?;
    let dir = super::checked_profile(
        dir,
        home.as_deref(),
        Some(&cwd),
        config_path.ok_or("unresolved server config")?,
    )?;
    validate_store(&dir)?;
    Ok(dir)
}

/// Recheck the store just before each bind. A runner can outlive a change to
/// the directory, and the bind would expose every new entry to the process.
fn validate_store(dir: &Path) -> Result<(), &'static str> {
    if dir.canonicalize().map_err(|_| INVALID_STORE)? != dir {
        return Err(INVALID_STORE);
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let metadata = std::fs::symlink_metadata(dir).map_err(|_| INVALID_STORE)?;
        if metadata.mode() & 0o777 != 0o700 {
            return Err(INVALID_STORE);
        }
    }
    let mut logged_in = false;
    for entry in std::fs::read_dir(dir).map_err(|_| INVALID_STORE)? {
        let entry = entry.map_err(|_| INVALID_STORE)?;
        match entry.file_name().to_str() {
            Some("auth.json") => logged_in = true,
            Some("auth.lock" | "auth.json.lock") => {}
            _ => return Err(INVALID_STORE),
        }
        let metadata = std::fs::symlink_metadata(entry.path()).map_err(|_| INVALID_STORE)?;
        if !metadata.is_file() || metadata.permissions().readonly() {
            return Err(INVALID_STORE);
        }
        #[cfg(unix)]
        if std::os::unix::fs::MetadataExt::nlink(&metadata) != 1 {
            return Err(INVALID_STORE);
        }
    }
    if !logged_in {
        return Err("not logged in");
    }
    Ok(())
}

pub(super) fn mount_args(login: &Path) -> Result<Vec<OsString>, &'static str> {
    validate_store(login)?;
    Ok([
        OsStr::new("--dir"),
        OsStr::new("/work/.codex"),
        OsStr::new("--bind"),
        login.as_os_str(),
        OsStr::new("/login"),
        OsStr::new("--symlink"),
        OsStr::new("/login/auth.json"),
        OsStr::new("/work/.codex/auth.json"),
        OsStr::new("--symlink"),
        OsStr::new("/login/auth.lock"),
        OsStr::new("/work/.codex/auth.lock"),
    ]
    .map(OsString::from)
    .to_vec())
}

#[cfg(test)]
#[path = "../../tests/unit/second_opinion/codex_boundary.rs"]
mod tests;
