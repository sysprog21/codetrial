Vendored from [`livekit-net` 0.2.1](https://crates.io/crates/livekit-net),
upstream revision `7c1db582186a030c9a766fa8b9fb3d05fd403124`, `livekit-net/`.
Licensed under Apache-2.0; see LICENSE.

Three changes from upstream:

- The tokio-tungstenite dependency changes from 0.29 to 0.30, including its
  upstream tests. The companion tokio-tungstenite patch moves its bundled
  certificate roots to webpki-roots 1, fixing RUSTSEC-2026-0381 without
  changing either transport implementation.
- `src/native/proxy.rs` tunnels `wss://` through `HTTPS_PROXY` with the
  `rustls-tls-webpki-roots` feature too, trusting the webpki-roots 1 roots the
  direct path uses. Upstream refuses a proxied `wss://` connection unless
  `rustls-tls-native-roots` is enabled, so LiveKit signaling failed on any
  network that requires a proxy. `Cargo.toml` adds `tokio-rustls` and
  `webpki-roots` to that feature for it.
- `src/native/direct.rs` starts a TCP connect attempt at once when its turn has
  come, instead of waiting on a timer that has already expired. Tokio rounds a
  timer up to the next millisecond, so on a paused clock, which the dispatch
  probes in `tests/unit/dispatch/http.rs` hold, the first attempt never started
  and no signaling connect reached the server.

Remove the Cargo patch and this directory when upstream releases a network
transport using tokio-tungstenite 0.30 or later whose proxied `wss://` path
works with `rustls-tls-webpki-roots` and whose first TCP connect attempt waits
on no timer.
