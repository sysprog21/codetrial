// Find and replace for the interview editor. The marks are a layer of their own
// behind the textarea, so they also show with syntax highlighting switched off.

import { historyKeystroke, isFindKeystroke } from "./editor.js";
import { IDENTIFIER_PART } from "./identifiers.js";
import { syncWorkspaceScroll } from "./workspace.js";

/// How long typing rests before the count is written: the region is live, and
/// a count per key would be read out over the typing.
const COUNT_PAUSE_MS = 400;

/// Every place `query` occurs in `text` as plain text, as [start, end], none
/// overlapping another.
export function findMatches(text, query, { matchCase, wholeWord } = {}) {
  if (!query) return [];
  let source = query.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&");
  if (wholeWord) {
    // Only an end that is a name character needs a boundary, so "dp[" still
    // matches in "dp[i]".
    const characters = [...query];
    if (IDENTIFIER_PART.test(characters[0]))
      source = `(?<!${IDENTIFIER_PART.source})${source}`;
    if (IDENTIFIER_PART.test(characters.at(-1)))
      source += `(?!${IDENTIFIER_PART.source})`;
  }
  const pattern = new RegExp(source, matchCase ? "gu" : "giu");
  return Array.from(text.matchAll(pattern), (match) => [
    match.index,
    match.index + match[0].length,
  ]);
}

const matchesText = (count) => `${count} match${count === 1 ? "" : "es"}`;

/// `locked` answers whether the code may no longer be changed. The caller asks
/// for `refresh` with each paint of the editor, before it syncs the layers'
/// scroll, and for `syncLock` when `locked` can have changed without the
/// textarea being disabled.
export function mountEditorFind(
  nodes,
  { applyEdit, restoreHistory, locked, mac },
) {
  const { editor, editorMarks: layer, editorFind: panel } = nodes;
  const part = (name) => panel.querySelector(`#editor-find-${name}`);
  const query = part("query");
  const replacement = part("replacement");
  const matchCase = part("case");
  const wholeWord = part("word");
  const status = part("status");
  // Changed in place: a node put into the editor's panel makes the browser
  // restyle all of the code, which a held Enter would do for every match.
  const said = status.appendChild(new Text());
  const closeButton = part("close");
  const replaceButtons = [part("replace"), part("replace-all")];
  let matches = [];
  let painted = null;
  // The buffer Replace all left, whose result stays until it changes.
  let reported = null;
  let pause = null;
  // An Enter that went down on Close and has yet to come up.
  let closing = false;

  const isField = (node) => node === query || node === replacement;

  const current = () =>
    matches.findIndex(
      ([start, end]) =>
        start === editor.selectionStart && end === editor.selectionEnd,
    );

  function countText() {
    if (!query.value) return "";
    if (!matches.length) return "No matches";
    const at = current();
    return at < 0
      ? matchesText(matches.length)
      : `${at + 1} of ${matches.length}`;
  }

  function announce(text) {
    clearTimeout(pause);
    if (text && text === said.data) {
      // A live region needs a change to announce the same message twice.
      said.data = "";
      pause = setTimeout(announce, 50, text);
    } else said.data = text;
  }

  function announceAfterPause() {
    announce("");
    pause = setTimeout(() => announce(countText()), COUNT_PAUSE_MS);
  }

  function paint() {
    const text = editor.value;
    const wanted = [text, query.value, matchCase.checked, wholeWord.checked];
    if (!painted || wanted.some((part, index) => part !== painted[index])) {
      painted = wanted;
      matches = findMatches(text, query.value, {
        matchCase: matchCase.checked,
        wholeWord: wholeWord.checked,
      });
      const content = document.createDocumentFragment();
      let last = 0;
      for (const [start, end] of matches) {
        const mark = document.createElement("mark");
        mark.textContent = text.slice(start, end);
        content.append(text.slice(last, start), mark);
        last = end;
      }
      // A trailing newline would collapse, as in highlight().
      content.append(text.slice(last), "\n");
      layer.replaceChildren(content);
    }
    layer.querySelector(".current")?.classList.remove("current");
    layer.children[current()]?.classList.add("current");
  }

  function refresh() {
    if (panel.hidden) return;
    paint();
    if (editor.value === reported) return;
    reported = null;
    if (said.data !== countText()) announceAfterPause();
  }

  /// Safari can move the focus to a field whose selection is set, and the next
  /// key pressed in the panel would go into the code.
  function keepingFocus(change) {
    const focused = document.activeElement;
    change();
    if (document.activeElement !== focused) focused.focus();
  }

  /// Selects a match and scrolls the editor to it. A textarea without focus does
  /// not scroll to its selection; the mark knows where the text is, wrapped or
  /// not.
  function select(index) {
    keepingFocus(() => editor.setSelectionRange(...matches[index]));
    paint();
    // Marks just painted anew are at the top until they are scrolled.
    syncWorkspaceScroll(nodes);
    const mark = layer.children[index].getBoundingClientRect();
    const view = editor.getBoundingClientRect();
    if (mark.left < view.left || mark.right > view.right)
      editor.scrollLeft +=
        mark.left - view.left - Math.max(view.width - mark.width, 0) / 2;
    if (mark.top < view.top || mark.bottom > view.bottom)
      editor.scrollTop += (mark.top + mark.bottom - view.top - view.bottom) / 2;
  }

  /// Marks the buffer as it is now, with the selected match, if any, in view.
  function show() {
    paint();
    const at = current();
    if (at < 0) syncWorkspaceScroll(nodes);
    else select(at);
  }

  /// The match after the selection, or before it, round the end of the buffer.
  function step(direction) {
    if (!matches.length) return;
    const from = editor.selectionStart;
    let index = current();
    if (index >= 0) index += direction;
    else {
      const after = matches.findIndex(([start]) => start >= from);
      index = Math.max(after, 0);
      if (direction < 0) index -= 1;
    }
    select((index + matches.length) % matches.length);
  }

  function walk(direction) {
    paint();
    reported = null;
    step(direction);
    announce(countText());
  }

  function search(event) {
    // An undo that cannot be prevented can reach the query of a closed panel.
    if (panel.hidden) return;
    // Selecting would break off an input method's word in Safari.
    if (event.isComposing) return announce("");
    paint();
    reported = null;
    if (current() < 0) step(1);
    announceAfterPause();
  }

  function replace() {
    paint();
    const at = current();
    if (at >= 0) {
      const [start, end] = matches[at];
      const caret = start + replacement.value.length;
      const value =
        editor.value.slice(0, start) +
        replacement.value +
        editor.value.slice(end);
      keepingFocus(() => applyEdit({ value, start: caret, end: caret }));
    }
    walk(1);
  }

  function replaceAll() {
    paint();
    const count = matches.length;
    const text = editor.value;
    const caret = editor.selectionStart;
    let value = "";
    let last = 0;
    let moved = caret;
    for (const [start, end] of matches) {
      value += text.slice(last, start) + replacement.value;
      last = end;
      if (caret >= end) moved += replacement.value.length - (end - start);
      else if (caret > start) moved = value.length;
    }
    value += text.slice(last);
    // Nothing found, or each match is the replacement already.
    if (value === text) {
      reported = null;
      return announce(countText());
    }
    keepingFocus(() => applyEdit({ value, start: moved, end: moved }));
    reported = editor.value;
    announce(`Replaced ${matchesText(count)}.`);
  }

  function open() {
    // From the panel the selection is the current match, not a new query.
    if (!panel.contains(document.activeElement)) {
      const chosen = editor.value.slice(
        editor.selectionStart,
        editor.selectionEnd,
      );
      if (chosen && !chosen.includes("\n")) {
        query.value = chosen;
        reported = null;
      }
    }
    panel.hidden = false;
    show();
    query.focus();
    query.select();
  }

  function close() {
    panel.hidden = true;
    painted = null;
    reported = null;
    layer.replaceChildren();
    announce("");
    // A disabled textarea takes no focus, which would drop to the body.
    (editor.disabled ? nodes.languageSelect : editor).focus();
  }

  function stepHistory(redo) {
    keepingFocus(() => restoreHistory(redo));
    show();
  }

  function syncLock() {
    const off = locked();
    // Disabling the focused control drops the focus, so it moves first.
    if (off && replaceButtons.includes(document.activeElement)) query.focus();
    for (const button of replaceButtons) button.disabled = off;
  }

  panel.addEventListener("keydown", (event) => {
    if (event.isComposing || event.keyCode === 229) return;
    const history = historyKeystroke(event, mac);
    // With Alt or Ctrl, Enter ends the turn or runs the tests.
    const enter =
      event.key === "Enter" &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey;
    if (isFindKeystroke(event, mac)) {
      event.preventDefault();
      if (!event.repeat) open();
    } else if (event.key === "Escape") {
      event.preventDefault();
      close();
    } else if (history && !isField(event.target)) {
      event.preventDefault();
      stepHistory(history === "redo");
    } else if (enter && event.target.matches("button")) {
      // A held Enter would press again, and from Close go on into the code, so
      // Close waits for the key to come up.
      if (event.repeat || event.target === closeButton) event.preventDefault();
      closing = event.target === closeButton;
    } else if (enter && event.target === query) walk(event.shiftKey ? -1 : 1);
  });
  for (const field of [query, matchCase, wholeWord])
    field.addEventListener("input", search);
  query.addEventListener("compositionend", search);
  part("previous").addEventListener("click", () => walk(-1));
  part("next").addEventListener("click", () => walk(1));
  part("replace").addEventListener("click", replace);
  part("replace-all").addEventListener("click", replaceAll);
  closeButton.addEventListener("click", close);
  closeButton.addEventListener("keyup", (event) => {
    if (closing && event.key === "Enter") close();
  });
  closeButton.addEventListener("blur", () => {
    closing = false;
  });
  // Chromium keeps one undo list for the page, and typing in the panel goes on
  // it. From elsewhere the browser would take that typing back, and the next
  // Replace would delete the name. A field that changes its type drops off the
  // list. Not before the task ends: the focus may be back by then.
  for (const field of [query, replacement])
    field.addEventListener("blur", () =>
      queueMicrotask(() => {
        if (field === document.activeElement) return;
        field.type = "search";
        field.type = "text";
      }),
    );
  // Nor does a step from a field of the panel go on to one elsewhere. Capturing,
  // to come before the editor's own listener, which would take that step.
  document.addEventListener(
    "beforeinput",
    (event) => {
      const { activeElement } = document;
      if (
        event.cancelable &&
        ["historyUndo", "historyRedo"].includes(event.inputType) &&
        isField(activeElement) &&
        event.target !== activeElement
      ) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    },
    true,
  );
  new MutationObserver(syncLock).observe(editor, {
    attributes: true,
    attributeFilter: ["readonly", "disabled"],
  });
  return { open, refresh, syncLock };
}
