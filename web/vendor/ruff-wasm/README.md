# Ruff browser assets

The interview editor formats Python with Ruff 0.17.8's WebAssembly build when
the candidate presses the toolbar's Format button. The version is pinned here
on its own, and this copy changes only when someone bumps it here.

`ruff_wasm.js` is the glue and `ruff_wasm_bg.wasm` is the formatter, 11 MB.
Both are fetched; `LICENSE` is committed. The glue starts the wasm by fetching
it from beside itself, so both files have to be served from this directory.

web/format-python.js imports the glue the first time a candidate formats
Python, so a candidate who never does never downloads either file. The page's
Content-Security-Policy already allows what this needs: same-origin scripts and
fetches, and WebAssembly compilation through `'wasm-unsafe-eval'`. Ruff runs in
the page, not in the runner Worker, because that Worker keeps the globals a
candidate's last run left behind and is terminated when a run overruns.

Ruff's WebAssembly API is marked experimental upstream, which is why the
version is pinned and both fetched files are checked against SHA256SUMS.

Run scripts/fetch-vendor.sh to download and scripts/verify-vendor.sh to verify.
The fetched files are ignored by Git. Updating Ruff requires updating the FETCH
URL, SHA256SUMS and LICENSE together, and the version in the repository's
THIRD-PARTY-NOTICES.md.

Upstream: https://github.com/astral-sh/ruff
