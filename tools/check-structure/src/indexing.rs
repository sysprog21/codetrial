//! rust-analyzer's SCIP index of the workspace, cached per workspace and
//! configuration under `target/check-structure/` and rebuilt only when a source
//! file changes.
//!
//! Indexing builds what the code needs at compile time, as `cargo check
//! --compile-time-deps` does: `rust-analyzer scip` compiles and runs the build
//! scripts, and compiles the proc macros and what they and the build scripts
//! depend on, into the workspace's target directory. The rest it only reads.
//! `scip` always does this (`cargo.buildScripts.enable` is the language
//! server's), and the index needs it to read the code as the compiler does:
//! which `cfg`s a build script sets, what it writes to `OUT_DIR`, what a proc
//! macro expands to. The lints see such generated items where the workspace's
//! own code uses them. The first index pays for the build; later ones, and the
//! next `cargo check`, find it done. Generated code is as fresh as the last
//! index: a change to a build script's other inputs alone does not index again.

use std::ffi::{OsStr, OsString};
use std::hash::{DefaultHasher, Hash, Hasher};
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::process::Command;

use crate::configuration::Configuration;
use crate::workspace::Workspace;
use crate::{Error, TOOL};

/// The index of one configuration of `workspace`.
pub fn index(workspace: &Workspace, configuration: &Configuration) -> Result<Vec<u8>, Error> {
    let cache = Cache::open(workspace, configuration)?;
    if let Some(bytes) = cache.cached()? {
        return Ok(bytes);
    }
    if configuration.is_default() {
        eprintln!("{TOOL}: indexing workspace...");
    } else {
        eprintln!("{TOOL}: indexing workspace with {configuration}...");
    }
    std::fs::create_dir_all(&cache.directory).map_err(|e| io_error(&cache.directory, e))?;
    let stamp_path = cache.stamp_path();
    remove_if_present(&stamp_path)?;
    let config = cache.directory.join("ra-config.json");
    std::fs::write(&config, &cache.ra_config).map_err(|e| io_error(&config, e))?;
    let index = cache.index_path();
    run_rust_analyzer(
        &workspace.root,
        cache.search_path.as_deref(),
        &config,
        &index,
    )?;
    std::fs::write(&stamp_path, cache.stamp).map_err(|e| io_error(&stamp_path, e))?;
    std::fs::read(&index).map_err(|e| io_error(&index, e))
}

pub struct Cache {
    directory: PathBuf,
    /// The settings rust-analyzer is given, as JSON.
    ra_config: String,
    search_path: Option<OsString>,
    stamp: String,
}

impl Cache {
    pub fn open(workspace: &Workspace, configuration: &Configuration) -> Result<Self, Error> {
        configuration.check(&workspace.root)?;
        let cfgs = configuration.cfgs(&workspace.root);
        let ra_config = configuration.settings().to_string();
        let search_path = rebased_search_path(std::env::var_os("PATH"), &workspace.root);
        Ok(Self {
            directory: cache_dir(workspace, configuration, &cfgs),
            stamp: stamp(workspace, search_path.as_deref(), &ra_config, &cfgs)?,
            ra_config,
            search_path,
        })
    }

    fn stamp_path(&self) -> PathBuf {
        self.directory.join("index.stamp")
    }

    fn index_path(&self) -> PathBuf {
        self.directory.join("index.scip")
    }

    pub fn cached(&self) -> Result<Option<Vec<u8>>, Error> {
        let path = self.stamp_path();
        match std::fs::read(&path) {
            Ok(stamp) if stamp == self.stamp.as_bytes() => (),
            Ok(_) => return Ok(None),
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(io_error(&path, e)),
        }
        let path = self.index_path();
        match std::fs::read(&path) {
            Ok(bytes) => Ok(Some(bytes)),
            Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
            Err(e) => Err(io_error(&path, e)),
        }
    }
}

/// Where the index of `configuration` of `workspace` is kept, when cargo
/// builds it with `cfgs`: each configuration's apart, whether the flags or
/// cargo's configuration choose it, so switching between them rebuilds
/// neither.
fn cache_dir(workspace: &Workspace, configuration: &Configuration, cfgs: &str) -> PathBuf {
    let mut hasher = DefaultHasher::new();
    hasher.write(workspace.root.to_string_lossy().as_bytes());
    configuration.hash(&mut hasher);
    hasher.write(cfgs.as_bytes());
    workspace
        .target_directory
        .join(TOOL)
        .join(format!("{:016x}", hasher.finish()))
}

/// What the index is built from: this tool, rust-analyzer, its settings, the
/// `cfg`s cargo builds with, and the sources. A change to how this tool builds
/// the index adds a marker line under its version, as `workspace-root
/// analyzer` marks launching the analyzer from the workspace root, so an index
/// an older build of the tool made is built again; the version itself is not
/// bumped for it.
fn stamp(
    workspace: &Workspace,
    search_path: Option<&OsStr>,
    ra_config: &str,
    cfgs: &str,
) -> Result<String, Error> {
    // The PATH entry may be rustup's proxy. Include its active component as
    // well, so a toolchain switch invalidates an index without executing RA.
    let mut rustup = Command::new("rustup");
    rustup
        .args(["which", "rust-analyzer"])
        .current_dir(&workspace.root);
    let component = searching(&mut rustup, search_path)
        .output()
        .ok()
        .filter(|output| output.status.success())
        .map(|output| PathBuf::from(String::from_utf8_lossy(&output.stdout).trim()));

    // Older stamps may have described a workspace's analyzer even when the
    // process ran under an override in the caller's directory.
    let mut stamp = format!(
        "{TOOL} {}\nworkspace-root analyzer\n",
        env!("CARGO_PKG_VERSION")
    );

    for path in analyzer_candidates(&workspace.root, search_path)
        .into_iter()
        .chain(component)
    {
        let meta = match std::fs::metadata(&path) {
            Ok(meta) if meta.is_file() => meta,
            Ok(_) => continue,
            Err(e)
                if matches!(
                    e.kind(),
                    ErrorKind::NotFound | ErrorKind::NotADirectory | ErrorKind::PermissionDenied
                ) =>
            {
                continue;
            }
            Err(e) => {
                stamp += &format!("{} unavailable {:?}\n", path.display(), e.kind());
                continue;
            }
        };
        let modified = meta.modified().map_err(|e| io_error(&path, e))?;
        stamp += &format!("{} {} {modified:?}\n", path.display(), meta.len());
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            stamp += &format!(
                "{} {} {} {} {}\n",
                meta.dev(),
                meta.ino(),
                meta.mode(),
                meta.ctime(),
                meta.ctime_nsec()
            );
        }
    }
    stamp += ra_config;
    stamp.push('\n');
    stamp += cfgs;
    for file in workspace.source_files()? {
        let hash = match std::fs::read(workspace.root.join(&file)) {
            Ok(bytes) => {
                let mut hasher = DefaultHasher::new();
                hasher.write(&bytes);
                format!("{:016x}", hasher.finish())
            }
            Err(e) if e.kind() == ErrorKind::NotFound => "missing".to_owned(),
            Err(e) => return Err(io_error(&workspace.root.join(&file), e)),
        };
        stamp += &format!("{hash} {file}\n");
    }
    Ok(stamp)
}

/// Where a Unix child with no PATH looks for a program. `Command` leaves the
/// lookup to the C library's `execvp` or `posix_spawnp`, whose default differs:
/// glibc's `_CS_PATH` is `/bin:/usr/bin`, musl's `/usr/local/bin:/bin:/usr/bin`
/// and macOS's `/usr/bin:/bin`. Their union may record a directory the child
/// never searches, which only costs a reindex, but misses none it does.
/// Elsewhere the lookup without PATH is not modeled.
const UNIX_DEFAULT_SEARCH_PATH: &str = "/usr/local/bin:/bin:/usr/bin";

/// Where a child launched from `root` with `search_path` may find
/// rust-analyzer.
fn analyzer_candidates(root: &Path, search_path: Option<&OsStr>) -> Vec<PathBuf> {
    // The OS can skip an inaccessible PATH entry. Record the candidates in
    // search order without trying to predict its permission checks.
    let tool = format!("rust-analyzer{}", std::env::consts::EXE_SUFFIX);
    let mut candidates = Vec::new();
    let default = cfg!(unix).then(|| OsStr::new(UNIX_DEFAULT_SEARCH_PATH));
    for path in search_path
        .or(default)
        .into_iter()
        .flat_map(std::env::split_paths)
    {
        candidates.push(root.join(&path).join(&tool));

        // A directory containing the PATH separator cannot be expressed as an
        // absolute entry. Also account for lookup before the child chdir.
        if path.is_relative()
            && let Ok(caller) = std::env::current_dir()
            && caller != root
        {
            candidates.push(caller.join(path).join(&tool));
        }
    }
    candidates
}

fn run_rust_analyzer(
    root: &Path,
    search_path: Option<&OsStr>,
    config: &Path,
    index: &Path,
) -> Result<(), Error> {
    let mut command = Command::new("rust-analyzer");
    searching(command.current_dir(root), search_path)
        .arg("scip")
        .arg(root)
        .arg("--config-path")
        .arg(config)
        .arg("--output")
        .arg(index);
    let output = crate::progress::while_waiting(
        "rust-analyzer is indexing (a cold index builds build scripts and takes minutes)",
        || command.output(),
    )
    .map_err(missing_rust_analyzer)?;
    let stderr = String::from_utf8_lossy(&output.stderr);

    // Without the standard library's source rust-analyzer still succeeds, but
    // leaves out every name in an expression it cannot type, such as one with a
    // `?`, and the lints would miss what those names reach.
    if stderr.contains("can't load standard library") {
        return Err(Error::new(
            "rust-analyzer cannot load the standard library, without which the index misses \
             uses: `rustup component add rust-src`",
        ));
    }
    if output.status.success() {
        return Ok(());
    }
    let last_lines: Vec<&str> = stderr.lines().rev().take(20).collect();
    let last_lines: Vec<&str> = last_lines.into_iter().rev().collect();
    Err(Error::new(format!(
        "rust-analyzer scip failed ({}):\n{}",
        output.status,
        last_lines.join("\n")
    )))
}

/// The caller's PATH with each entry taken from the workspace root, where the
/// children run, or none when the caller has none.
///
/// An unset PATH is not an empty one. Unset, a child searches the system's
/// default directories; empty, or rebased to the root alone, it searches
/// nowhere useful and a system rust-analyzer or rustup is not found.
fn rebased_search_path(inherited: Option<OsString>, root: &Path) -> Option<OsString> {
    let inherited = inherited?;
    Some(
        std::env::join_paths(std::env::split_paths(&inherited).map(|path| root.join(path)))
            .unwrap_or(inherited),
    )
}

/// `command`, told to look for programs along `search_path`, or left to the
/// default search when there is none.
fn searching<'a>(command: &'a mut Command, search_path: Option<&OsStr>) -> &'a mut Command {
    match search_path {
        Some(search_path) => command.env("PATH", search_path),
        None => command,
    }
}

fn missing_rust_analyzer(error: std::io::Error) -> Error {
    if error.kind() == ErrorKind::NotFound {
        Error::new(format!(
            "rust-analyzer is not on PATH: {TOOL} reads the index that `rust-analyzer scip` writes"
        ))
    } else {
        Error::new(format!("cannot run rust-analyzer: {error}"))
    }
}

fn remove_if_present(path: &Path) -> Result<(), Error> {
    match std::fs::remove_file(path) {
        Err(e) if e.kind() != ErrorKind::NotFound => Err(io_error(path, e)),
        _ => Ok(()),
    }
}

fn io_error(path: &Path, error: std::io::Error) -> Error {
    Error::new(format!("{}: {error}", path.display()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cached_requires_matching_stamp_and_index_in_the_configuration_directory() {
        let directory =
            std::env::temp_dir().join(format!("check-structure-test-{}", std::process::id()));
        std::fs::create_dir_all(&directory).unwrap();
        let cache = Cache {
            directory: directory.clone(),
            ra_config: String::new(),
            search_path: None,
            stamp: "current".to_owned(),
        };
        let index = directory.join("index.scip");
        let stamp = directory.join("index.stamp");
        std::fs::write(&index, b"scip").unwrap();
        assert_eq!(cache.cached().unwrap(), None);
        std::fs::write(&stamp, "stale").unwrap();
        assert_eq!(cache.cached().unwrap(), None);
        std::fs::write(&stamp, [0xff]).unwrap();
        assert_eq!(cache.cached().unwrap(), None);
        std::fs::write(&stamp, "current").unwrap();
        assert_eq!(cache.cached().unwrap().as_deref(), Some(&b"scip"[..]));
        let other = Cache {
            directory: directory.join("another-config"),
            ra_config: String::new(),
            search_path: None,
            stamp: "current".into(),
        };
        assert_eq!(other.cached().unwrap(), None);
        std::fs::remove_file(&index).unwrap();
        assert_eq!(cache.cached().unwrap(), None);
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn each_configuration_keeps_its_index_apart_whether_flags_or_cargo_choose_it() {
        let workspace = Workspace {
            root: PathBuf::from("/w"),
            target_directory: PathBuf::from("/w/target"),
            packages: Vec::new(),
        };
        let host = Configuration::default();
        let mut windows = Configuration::default();
        windows.target("x86_64-pc-windows-msvc").unwrap();
        let directories = [
            cache_dir(&workspace, &host, "unix\n"),
            // `RUSTFLAGS='--cfg shuttle'`
            cache_dir(&workspace, &host, "shuttle\nunix\n"),
            // `build.target`, and `--target`
            cache_dir(&workspace, &host, "windows\n"),
            cache_dir(&workspace, &windows, "windows\n"),
        ];
        for (index, directory) in directories.iter().enumerate() {
            assert!(directory.starts_with("/w/target/check-structure"));
            assert!(!directories[..index].contains(directory), "{index}");
        }
        assert_eq!(cache_dir(&workspace, &host, "unix\n"), directories[0]);
    }

    /// Without a PATH a child finds a system rust-analyzer in the C
    /// library's default directories, so an upgrade there must change the
    /// stamp too.
    #[cfg(unix)]
    #[test]
    fn an_unset_path_records_the_default_search_directories() {
        let candidates = analyzer_candidates(Path::new("/w"), None);
        for directory in ["/usr/local/bin", "/bin", "/usr/bin"] {
            let candidate = Path::new(directory).join("rust-analyzer");
            assert!(candidates.contains(&candidate), "{candidates:?}");
        }
        assert_eq!(
            analyzer_candidates(Path::new("/w"), Some(OsStr::new("/opt/bin"))),
            [PathBuf::from("/opt/bin/rust-analyzer")]
        );
    }

    /// Without a PATH a child searches the system's default directories, and
    /// an empty one, or the workspace root alone, would search nowhere and
    /// miss a system rust-analyzer or rustup.
    #[test]
    fn an_unset_path_is_left_unset_for_the_children() {
        let root = Path::new("/w");
        assert_eq!(rebased_search_path(None, root), None);
        let mut command = Command::new("rust-analyzer");
        searching(&mut command, None);
        assert_eq!(command.get_envs().count(), 0);

        let rebased = rebased_search_path(Some(OsString::from("bin")), root);
        assert_eq!(rebased.as_deref(), Some(OsStr::new("/w/bin")));
        searching(&mut command, rebased.as_deref());
        assert_eq!(
            command.get_envs().collect::<Vec<_>>(),
            [(OsStr::new("PATH"), Some(OsStr::new("/w/bin")))]
        );
    }
}
