import { test } from "node:test";
import assert from "node:assert/strict";
import { loadInterview } from "./source.js";
import {
  createEditorHistory,
  editorSnapshot,
} from "../../web/editor-history.js";

const snapshot = (
  value,
  start = value.length,
  end = start,
  direction = "none",
) => ({ value, start, end, direction });

test("interleaved deletions undo and redo within their own language", () => {
  const history = createEditorHistory();
  const python = snapshot("AAA\nBBB");
  const javascript = snapshot("111\n222");
  const pythonDeleted = snapshot("AAA\n");
  const javascriptDeleted = snapshot("111\n");
  history.select("python", python);
  history.select("javascript", javascript, python);
  history.record(javascript, javascriptDeleted);
  history.select("python", python, javascriptDeleted);
  history.record(python, pythonDeleted);
  history.select("javascript", javascript, pythonDeleted);
  assert.deepEqual(history.undo(), javascript);
  history.select("python", python, javascript);
  assert.deepEqual(history.undo(), python);
  history.select("javascript", javascript, python);
  assert.deepEqual(history.redo(), javascriptDeleted);
  history.select("python", python, javascriptDeleted);
  assert.deepEqual(history.redo(), pythonDeleted);
});

test("switching without editing neither creates an entry nor loses redo", () => {
  const history = createEditorHistory();
  const before = snapshot("before");
  const after = snapshot("after");
  history.select("python", before);
  history.record(before, after);
  assert.deepEqual(history.undo(), before);
  history.select("javascript", snapshot("js"), before);
  assert.equal(history.undo(), null);
  history.select("python", before, snapshot("js"));
  assert.deepEqual(history.redo(), after);
});

test("a new edit discards only that language's redo branch", () => {
  const history = createEditorHistory();
  history.select("python", snapshot("a"));
  history.record(snapshot("a"), snapshot("b"));
  history.undo();
  history.select("javascript", snapshot("1"), snapshot("a"));
  history.record(snapshot("1"), snapshot("2"));
  history.undo();
  history.select("python", snapshot("a"), snapshot("1"));
  history.record(snapshot("a"), snapshot("c"));
  assert.equal(history.redo(), null);
  history.select("javascript", snapshot("1"), snapshot("c"));
  assert.deepEqual(history.redo(), snapshot("2"));
});

test("undo and redo restore distinct selection bounds and direction", () => {
  const history = createEditorHistory();
  const before = snapshot("one\ntwo", 0, 7, "backward");
  const after = snapshot("# one\n# two", 2, 11, "backward");
  history.select("python", before);
  history.record(before, after);
  assert.deepEqual(history.undo(), before);
  assert.deepEqual(history.redo(), after);
});

test("each language has its own bounded history", () => {
  const history = createEditorHistory({ limit: 2 });
  history.select("python", snapshot("0"));
  for (let i = 1; i <= 3; i++)
    history.record(snapshot(String(i - 1)), snapshot(String(i)));
  history.select("javascript", snapshot("js"), snapshot("3"));
  history.record(snapshot("js"), snapshot("changed"));
  history.select("python", snapshot("3"), snapshot("changed"));
  assert.deepEqual(history.undo(), snapshot("2"));
  assert.deepEqual(history.undo(), snapshot("1"));
  assert.equal(history.undo(), null);
  history.select("javascript", snapshot("changed"), snapshot("1"));
  assert.deepEqual(history.undo(), snapshot("js"));
});

test("adjacent typing groups but cursor movement and pauses split entries", () => {
  const history = createEditorHistory({ groupDelay: 100 });
  history.select("python", snapshot(""));
  history.record(snapshot(""), snapshot("a"), "insertText", 0);
  history.record(snapshot("a"), snapshot("ab"), "insertText", 50);
  history.record(snapshot("ab"), snapshot("abc"), "insertText", 200);
  assert.deepEqual(history.undo(), snapshot("ab"));
  assert.deepEqual(history.undo(), snapshot(""));
  history.redo();
  history.breakGroup();
  history.record(snapshot("ab"), snapshot("abd"), "insertText", 220);
  assert.deepEqual(history.undo(), snapshot("ab"));
});

test("selection-only edits preserve redo and create no text history", () => {
  const history = createEditorHistory();
  history.select("python", snapshot("a"));
  history.record(snapshot("a"), snapshot("b"));
  history.undo();
  history.record(snapshot("a"), snapshot("a", 0));
  assert.deepEqual(history.redo(), snapshot("b"));
});

test("snapshot objects cannot mutate stored history", () => {
  const history = createEditorHistory();
  const before = snapshot("before");
  history.select("python", before);
  history.record(before, snapshot("after"));
  before.value = "mutated";
  const restored = history.undo();
  assert.equal(restored.value, "before");
  restored.value = "mutated again";
  history.redo();
  assert.equal(history.undo().value, "before");
});

test("starter buffer replacement through applyEditorEdit is one undoable edit", () => {
  const before = snapshot("candidate solution\n", 0, 9, "backward");
  const starter = "starter\n";
  const inputs = [];
  const editor = {
    value: before.value,
    selectionStart: before.start,
    selectionEnd: before.end,
    selectionDirection: before.direction,
    setSelectionRange(start, end, direction = "none") {
      this.selectionStart = start;
      this.selectionEnd = end;
      this.selectionDirection = direction;
    },
    dispatchEvent() {
      inputs.push(this.value);
    },
  };
  const editorHistory = createEditorHistory();
  editorHistory.select("python", before);
  const scope = {
    nodes: { editor },
    editorHistory,
    editorSnapshot,
    editorComposition: null,
    editorDrag: null,
    compositionTimer: null,
    pendingEditorEdit: null,
    observedEditor: before,
    applyingProgrammaticEdit: false,
    revealCaret() {},
    clearTimeout,
    Event,
  };
  const { applyEditorEdit } = loadInterview(
    ["applyEditorEdit", "finishEditorComposition", "finishEditorDrag"],
    scope,
  );
  applyEditorEdit({ value: starter, start: 0, end: 0 });
  assert.deepEqual(inputs, [starter]);
  assert.deepEqual(editorHistory.undo(), before);
  assert.equal(editorHistory.undo(), null);
  assert.deepEqual(editorHistory.redo(), snapshot(starter, 0));
});

test("a formatted entry counts until undo takes the buffer back past it", () => {
  const history = createEditorHistory();
  const typed = snapshot("x  =  1");
  const formatted = snapshot("x = 1");
  const edited = snapshot("x = 12");
  history.select("python", snapshot(""));
  history.record(snapshot(""), typed);
  assert.equal(history.formatted(), false);
  history.record(typed, formatted);
  history.markFormatted();
  history.record(formatted, edited);
  assert.equal(history.formatted(), true);
  history.undo();
  assert.equal(history.formatted(), true);
  history.undo();
  assert.equal(history.formatted(), false);
  history.redo();
  assert.equal(history.formatted(), true);
  // Each language keeps its own.
  history.select("javascript", snapshot(""), formatted);
  assert.equal(history.formatted(), false);
});

test("a formatted entry pushed out past the limit still counts", () => {
  const history = createEditorHistory({ limit: 2 });
  history.select("python", snapshot(""));
  history.record(snapshot(""), snapshot("a"));
  history.markFormatted();
  history.record(snapshot("a"), snapshot("ab"));
  history.record(snapshot("ab"), snapshot("abc"));
  history.undo();
  history.undo();
  assert.equal(history.undo(), null);
  assert.equal(history.formatted(), true);
});

test("a starter mark covers an earlier formatted one", () => {
  const history = createEditorHistory({ limit: 2 });
  history.select("python", snapshot("start"));
  // A mark with no entry to hold it describes the buffer at cursor 0.
  history.markFormatted();
  assert.equal(history.formatted(), true);
  history.record(snapshot("start"), snapshot("formatted"));
  history.markFormatted();
  history.record(snapshot("formatted"), snapshot("starter"));
  history.markStarter();
  assert.equal(history.formatted(), false);
  history.undo();
  assert.equal(history.formatted(), true);
  history.redo();
  assert.equal(history.formatted(), false);
  // The starter entry pushed out past the limit still covers the format.
  history.record(snapshot("starter"), snapshot("starter!"));
  history.record(snapshot("starter!"), snapshot("starter!!"));
  history.undo();
  history.undo();
  assert.equal(history.undo(), null);
  assert.equal(history.formatted(), false);
});

// A mark made without an edit describes the buffer at the cursor only: an
// entry waiting to be redone keeps the answer it had before the mark.
test("a mark made without an edit does not reach an entry waiting on redo", () => {
  const history = createEditorHistory();
  history.select("python", snapshot(""));
  history.record(snapshot(""), snapshot("x = 1\n"));
  history.record(snapshot("x = 1\n"), snapshot("x = 1\ndef f():\n    pass\n"));
  history.undo();
  // "The code is already formatted." on the first entry's buffer.
  history.markFormatted();
  assert.equal(history.formatted(), true);
  history.redo();
  assert.equal(history.formatted(), false);
  history.undo();
  assert.equal(history.formatted(), true);
});

test("a Restore on the starter does not reach an entry waiting on redo", () => {
  const history = createEditorHistory();
  history.select("python", snapshot("start"));
  history.record(snapshot("start"), snapshot("formatted"));
  history.markFormatted();
  history.record(snapshot("formatted"), snapshot("formatted!"));
  history.undo();
  // A Restore that finds the starter already there marks this buffer.
  history.markStarter();
  assert.equal(history.formatted(), false);
  history.redo();
  assert.equal(history.formatted(), true);
});
