/// Where the caret sits in the editor's content, padding included and scrolling
/// not. A textarea exposes selection offsets but no caret rectangle, so this
/// matches its text metrics in a temporary mirror, wrapping and tab stops too.
export function caretOffset(editor) {
  const style = getComputedStyle(editor);
  const mirror = document.createElement("div");
  mirror.className = "editor-caret-mirror";
  for (const property of [
    "font",
    "letterSpacing",
    "lineHeight",
    "padding",
    "tabSize",
    "whiteSpace",
    "overflowWrap",
    "wordBreak",
  ])
    mirror.style[property] = style[property];
  mirror.style.width = `${editor.clientWidth}px`;
  mirror.textContent = editor.value.slice(0, editor.selectionStart);
  const caret = document.createElement("span");
  caret.textContent = editor.value.slice(editor.selectionStart) || "\u200b";
  mirror.append(caret);
  // Not beside the editor, where it makes the whole textarea lay out again.
  document.body.append(mirror);
  const offset = {
    x: caret.offsetLeft,
    y: caret.offsetTop,
    line: parseFloat(style.lineHeight),
    glyph: caret.getClientRects()[0].height,
  };
  mirror.remove();
  return offset;
}

/// Scrolls the editor as little as shows the caret. The browser does this after
/// its own edits but not after a script assigns `value`. A selection is left
/// alone: indenting a block must not move the view to one end of it.
export function revealCaret(editor) {
  if (editor.selectionStart !== editor.selectionEnd) return;
  const { x, y, line, glyph } = caretOffset(editor);
  const { clientWidth, clientHeight } = editor;
  // The caret's glyph is centered in a taller row; the whole row is shown.
  const top = y - (line - glyph) / 2;
  if (top < editor.scrollTop) editor.scrollTop = top;
  else if (top + line > editor.scrollTop + clientHeight)
    editor.scrollTop = Math.ceil(top + line - clientHeight);
  // Back to the start of the line when the caret fits there, so the indent of
  // a new line is not cut off after a long one.
  if (x < editor.scrollLeft) editor.scrollLeft = x < clientWidth ? 0 : x;
  else if (x >= editor.scrollLeft + clientWidth)
    editor.scrollLeft = x + 1 - clientWidth;
}
