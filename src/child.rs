//! Child processes started as the leaders of their own process groups.

use std::ffi::OsStr;
use std::path::PathBuf;
use std::process::{Child, ExitStatus};
use std::time::{Duration, Instant};

/// Kill the child's process group, where there are groups: its id is the
/// child's pid, since it was started as the leader of its own group. One
/// function for every platform, so a test of it covers them all.
pub(crate) fn kill_group(child: &mut Child) {
    #[cfg(unix)]
    {
        use std::process::{Command, Stdio};
        let group = format!("-{}", child.id());
        let _status = Command::new("kill")
            .args(["-KILL", "--", &group])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
    let _killed = child.kill();
}

/// Kills the child's group and reaps its leader, for a child given up on.
pub(crate) fn kill_and_reap(child: &mut Child) {
    kill_group(child);
    let _reaped = child.wait();
}

/// Waits for `child` until `deadline`: its status, or `None` once the
/// deadline passed and its group was killed and reaped. The group is
/// signalled while its leader is still unreaped, so the group id cannot have
/// been reused. A child whose status cannot be read is not signalled at all,
/// since its id may already belong to another process; its error is
/// returned. No sleep runs past the deadline.
pub(crate) fn wait_until(
    child: &mut Child,
    deadline: Instant,
) -> std::io::Result<Option<ExitStatus>> {
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return Ok(Some(status)),
            Ok(None) if Instant::now() >= deadline => {
                kill_and_reap(child);
                return Ok(None);
            }
            Ok(None) => std::thread::sleep(
                deadline
                    .saturating_duration_since(Instant::now())
                    .min(Duration::from_millis(20)),
            ),
            Err(error) => return Err(error),
        }
    }
}

/// `binary` on the search path `path`, as the file it is: the first one that
/// is executable, as a shell would pick, since a file without the bit earlier
/// on the path is not what running the name runs.
pub(crate) fn find_on(binary: &str, path: &OsStr) -> Option<PathBuf> {
    std::env::split_paths(path)
        .map(|dir| dir.join(binary))
        .find(|candidate| {
            std::fs::metadata(candidate).is_ok_and(|meta| {
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    meta.is_file() && meta.permissions().mode() & 0o111 != 0
                }
                #[cfg(not(unix))]
                {
                    meta.is_file()
                }
            })
        })
}
