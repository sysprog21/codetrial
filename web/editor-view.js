// What the interview's code editor paints behind its textarea, for a page that
// keeps its own textarea: syntax colours, a line-number gutter, the active
// line and the bracket pair at the caret.
//
// The textarea stays the source of truth and keeps native editing. Two layers
// sit behind it and only paint, and they follow its scroll. The painting is
// the interview's own `paintWorkspace`; this adds what that page keeps in its
// state instead: the token cache, the grammar load and the frame schedule.

import { parseSyntax, prepareLanguage } from "./syntax-parser.js";
import { tokenize } from "./tokenizer.js";
import { paintWorkspace, syncWorkspaceScroll } from "./workspace.js";

/// Paints `editor`'s buffer into the `.editor-highlight` and `.editor-lines`
/// layers of `stack`, in the language `language()` names. Returns `paint`, to
/// call after the buffer or the language changed without an input event, and
/// `refresh`, which paints at the next frame.
export function mountEditorView({ stack, editor, language }) {
  const nodes = {
    editor,
    editorStack: stack,
    editorHighlight: stack.querySelector(".editor-highlight"),
    editorLines: stack.querySelector(".editor-lines"),
  };
  const cache = { lines: 0, editor: null, frame: null };
  let tokenCache = null;
  const grammars = new Set();

  // Tokens of the buffer, parsed once per buffer and language. The grammar
  // loads on first use; until it has, the scanner classifies, and the paint
  // is repeated when the grammar arrives.
  function classify(code, name) {
    if (tokenCache?.code !== code || tokenCache?.language !== name) {
      tokenCache = {
        code,
        language: name,
        ...tokenize(code, name, parseSyntax),
      };
    }
    return tokenCache;
  }

  function load(name) {
    if (grammars.has(name)) return;
    grammars.add(name);
    prepareLanguage(name)
      .then(() => {
        tokenCache = null;
        cache.editor = null;
        paint();
      })
      // The scanner's colours stay; a grammar is an improvement, not a need.
      .catch(() => {});
  }

  function paint() {
    const name = language();
    load(name);
    paintWorkspace(
      {
        nodes,
        code: editor.value,
        language: name,
        options: { highlight: true },
        tokens: classify,
        cache,
      },
      document.activeElement === editor,
    );
  }

  // Input and selectionchange can arrive in the same frame; the buffer is read
  // once, at paint time.
  function refresh() {
    if (cache.frame !== null) return;
    cache.frame = requestAnimationFrame(() => {
      cache.frame = null;
      paint();
    });
  }

  editor.addEventListener("input", refresh);
  editor.addEventListener("scroll", () => syncWorkspaceScroll(nodes));
  editor.addEventListener("focus", paint);
  editor.addEventListener("blur", paint);
  document.addEventListener("selectionchange", () => {
    if (document.activeElement === editor) refresh();
  });
  paint();
  return { paint, refresh };
}
