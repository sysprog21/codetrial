Vendored from [`tauri-plugin-single-instance` 2.5.5](https://crates.io/crates/tauri-plugin-single-instance),
upstream revision `128190689dbe59b59d344e01bf07b00862aa3791`,
`plugins/single-instance/`. Licensed under Apache-2.0 or MIT; see
LICENSE_APACHE-2.0 and LICENSE_MIT. The upstream README is README.upstream.md.

Only the Linux backend changes: zbus moves from 5 to 6.12, the first zbus 6
release that fixes RUSTSEC-2026-0724, RUSTSEC-2026-0740 and RUSTSEC-2026-0752.
No published plugin version accepts zbus 6, which dropped the blocking API the
backend used, so the sources, the tests and the upstream README carry the port
from [plugins-workspace#3759](https://github.com/tauri-apps/plugins-workspace/pull/3759)
at revision `f88a7fdae2e6467803a5ac7fd5cc58f066b4eb58`. Two things differ from
that port, both in `Cargo.toml`:

- zbus 6.12 is required rather than 6.2, so that no lockfile can resolve an
  affected release.
- zbus's `unixexec` feature stays on, as it was with zbus 5. The port drops
  it, and a second launch on a session bus at a `unixexec:` address then starts
  its own instance. The crate documentation in `src/lib.rs`, kept as the port
  has it, still lists that limit.

On Linux the callback must not make blocking zbus calls or call `destroy`; the
crate documentation says why.

Remove the Cargo patch in `desktop/Cargo.toml` and this directory when upstream
releases a version that requires zbus 6.12 or later.
