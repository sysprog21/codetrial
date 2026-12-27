// Python formatting for the interview editor's Format button.
// Ruff's WebAssembly build is imported on first use rather than with the
// page, so a candidate who never formats Python never downloads it.
import { retryingImport } from "./format.js";

const MODULE = new URL("./vendor/ruff-wasm/ruff_wasm.js", import.meta.url);

/// Imports the glue module and starts its WebAssembly, which the glue fetches
/// from beside itself.
async function loadRuff(url) {
  const ruff = await import(url.href);
  await ruff.default();
  return ruff;
}

/// Ruff names a failure as a byte range into the UTF-8 text it was given. The
/// editor speaks lines and columns, counted from one like Prettier's, with a
/// column in UTF-16 units: a character outside the BMP counts as two. A
/// leading byte order mark is kept, since Ruff counts its bytes and the editor
/// its character.
function place(code, byteOffset) {
  const head = new TextDecoder("utf-8", { ignoreBOM: true }).decode(
    new TextEncoder().encode(code).subarray(0, byteOffset),
  );
  const lines = head.split("\n");
  return { line: lines.length, column: lines[lines.length - 1].length + 1 };
}

/// A formatter with its own copy of Ruff, loaded on its first call.
///
/// The returned function takes what the JavaScript formatter takes, formats
/// `code` as one whole buffer and answers rather than throws, so the caller
/// has one shape to handle. Ruff maps no caret, so `caret` is not read,
/// `cursor` is the end of the formatted text and a selection collapses there.
/// `indent` is the lobby's indentation unit and decides the style and width.
/// The workspace is built from the first call's indent, since the lobby fixes
/// it for the page. The line length and the quote style are set here, and
/// everything else stays at Ruff's defaults.
export function createPythonFormatter(load = loadRuff) {
  const loaded = retryingImport(load, MODULE);
  let workspace = null;

  return async function formatPython(code, caret, indent) {
    let ruff;
    try {
      ruff = await loaded();
    } catch {
      return { ok: false, message: "The formatter could not be loaded" };
    }
    try {
      workspace ??= new ruff.Workspace(
        {
          "line-length": 88,
          "indent-width": indent === "\t" ? 4 : indent.length,
          format: {
            "indent-style": indent === "\t" ? "tab" : "space",
            "quote-style": "double",
          },
        },
        ruff.PositionEncoding.Utf16,
      );
      const value = workspace.format(code);
      return { ok: true, value, cursor: value.length };
    } catch (error) {
      const text = String(error?.message ?? error);
      const range = / at byte range (\d+)\.\.\d+$/.exec(text);
      if (!range) return { ok: false, message: text };
      const at = place(code, Number(range[1]));
      return {
        ok: false,
        message: `${text.slice(0, range.index)} at line ${at.line}, column ${at.column}`,
      };
    }
  };
}
