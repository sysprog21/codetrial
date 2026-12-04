use super::{login_dir, mount_args};
use std::ffi::OsString;
use std::path::{Path, PathBuf};

struct Fixture {
    root: PathBuf,
    store: PathBuf,
    config: PathBuf,
}

impl Fixture {
    fn new() -> Self {
        let name = crate::accounts::random_token(12).unwrap();
        let root = std::env::temp_dir().join(format!("codetrial-codex-profile-{name}"));
        let mut private_dir = std::fs::DirBuilder::new();
        #[cfg(unix)]
        std::os::unix::fs::DirBuilderExt::mode(&mut private_dir, 0o700);
        private_dir.create(&root).unwrap();
        let root = root.canonicalize().unwrap();
        let store = root.join("login");
        let config = root.join("server").join("custom.env");
        private_dir.create(&store).unwrap();
        std::fs::create_dir(config.parent().unwrap()).unwrap();
        std::fs::write(&config, b"test fixture").unwrap();
        std::fs::write(store.join("auth.json"), b"test fixture").unwrap();
        Self {
            root,
            store,
            config,
        }
    }

    fn checked(&self, dir: &Path) -> Result<PathBuf, &'static str> {
        login_dir(Some(dir.as_os_str()), Some(&self.config))
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _removed = std::fs::remove_dir_all(&self.root);
    }
}

#[test]
fn only_an_explicit_dedicated_login_directory_can_be_mounted() {
    let f = Fixture::new();
    assert!(login_dir(None, Some(&f.config)).is_err());
    assert!(login_dir(Some("".as_ref()), Some(&f.config)).is_err());
    assert!(f.checked(Path::new(".")).is_err());
    assert!(login_dir(Some(f.store.as_os_str()), None).is_err());
    assert_eq!(
        f.checked(f.config.parent().unwrap()),
        Err("profile overlaps server config")
    );
    assert_eq!(f.checked(&f.root), Err("profile overlaps server config"));
    assert_eq!(f.checked(&f.store), Ok(f.store.clone()));
    std::fs::write(f.store.join("auth.json.lock"), b"").unwrap();
    std::fs::write(f.store.join("auth.lock"), b"").unwrap();
    let args = mount_args(&f.store).unwrap();
    let expected: Vec<OsString> = [
        "--dir",
        "/work/.codex",
        "--bind",
        f.store.to_str().unwrap(),
        "/login",
        "--symlink",
        "/login/auth.json",
        "/work/.codex/auth.json",
        "--symlink",
        "/login/auth.lock",
        "/work/.codex/auth.lock",
    ]
    .into_iter()
    .map(OsString::from)
    .collect();
    assert_eq!(args, expected);
    std::fs::write(f.store.join("config.toml"), b"").unwrap();
    assert!(f.checked(&f.store).is_err());
    assert!(mount_args(&f.store).is_err());
}

#[cfg(unix)]
#[test]
fn links_to_other_files_cannot_enter_the_login_mount() {
    let f = Fixture::new();
    let alias = f.root.join("alias");
    std::os::unix::fs::symlink(&f.store, &alias).unwrap();
    assert!(f.checked(&alias).is_err());
    assert!(mount_args(&alias).is_err());
    let link = f.store.join("auth.json.lock");
    std::os::unix::fs::symlink(&f.config, &link).unwrap();
    assert!(mount_args(&f.store).is_err());
    std::fs::remove_file(&link).unwrap();
    std::fs::hard_link(&f.config, &link).unwrap();
    assert!(mount_args(&f.store).is_err());
}

#[cfg(unix)]
#[test]
fn the_login_store_is_private() {
    use std::os::unix::fs::PermissionsExt;

    let f = Fixture::new();
    let set_mode = |path: &Path, mode| {
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode)).unwrap();
    };
    set_mode(&f.store, 0o777);
    assert!(f.checked(&f.store).is_err());
    set_mode(&f.store, 0o700);
    assert!(mount_args(&f.store).is_ok());
}
