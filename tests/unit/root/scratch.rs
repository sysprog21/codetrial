//! A path of a unit test's own in the system temp directory, declared by path
//! from `src/lib.rs`.

use std::path::{Path, PathBuf};

/// A scratch path that removes itself when the test ends, whatever the test
/// made of it: a directory, or a database with its WAL sidecars. Drop rather
/// than a call at the end of each test, because a test that ends by panicking
/// is exactly the one whose leftovers you want gone.
///
/// The path is unique, so two concurrent `cargo test` runs never share one.
pub(crate) struct Scratch(PathBuf);

impl Scratch {
    /// A path nothing exists at yet.
    pub(crate) fn new(label: &str) -> Self {
        Self(std::env::temp_dir().join(format!(
            "codetrial-unit-{label}-{}",
            crate::accounts::random_token(12).unwrap()
        )))
    }

    /// A directory that exists and is empty.
    pub(crate) fn dir(label: &str) -> Self {
        let scratch = Self::new(label);
        std::fs::create_dir(&scratch.0).unwrap();
        scratch
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        for suffix in ["", "-wal", "-shm"] {
            let _ = std::fs::remove_file(format!("{}{suffix}", self.0.display()));
        }
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

impl AsRef<Path> for Scratch {
    fn as_ref(&self) -> &Path {
        &self.0
    }
}

impl std::ops::Deref for Scratch {
    type Target = Path;
    fn deref(&self) -> &Path {
        &self.0
    }
}
