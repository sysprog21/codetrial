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
  };
  mirror.remove();
  return offset;
}
