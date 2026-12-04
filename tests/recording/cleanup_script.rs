//! The operator's retention cleanup script, run against a scratch database.

use std::path::Path;

/// `scripts/recording-cleanup.sh`, found only where the `sqlite3` it runs is
/// installed.
pub(crate) struct CleanupScript;

impl CleanupScript {
    /// `None`, and a skip on stderr, without `sqlite3`. CI installs it, so a
    /// skip there hides a lost test and fails instead.
    pub(crate) fn find() -> Option<Self> {
        let missing = std::process::Command::new("sh")
            .args(["-c", "command -v sqlite3"])
            .output()
            .map(|out| !out.status.success())
            .unwrap_or(true);
        if missing {
            assert_ne!(
                std::env::var("CI").as_deref(),
                Ok("true"),
                "sqlite3 is not installed, and CI must run this test"
            );
            eprintln!("skipping: sqlite3 is not installed");
            return None;
        }
        Some(Self)
    }

    /// Runs the script on the database at `db` with `args` after it.
    pub(crate) fn run(&self, db: &Path, args: &[&str]) -> std::process::Output {
        std::process::Command::new("sh")
            .arg("./scripts/recording-cleanup.sh")
            .arg("--db")
            .arg(db)
            .args(args)
            .output()
            .unwrap()
    }
}
