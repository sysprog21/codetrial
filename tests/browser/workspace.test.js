import { test } from "node:test";
import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import { mountWorkspace } from "../../web/workspace.js";
import {
  createEditorHistory,
  editorSnapshot,
} from "../../web/editor-history.js";
import { stubGlobal } from "./source.js";

function press(editor, key, modifiers = {}) {
  const event = new Event("keydown", { cancelable: true });
  Object.assign(event, { key, ...modifiers });
  editor.dispatchEvent(event);
  return event.defaultPrevented;
}

class Node extends EventTarget {
  value = "";
  readOnly = false;
  selectionStart = 0;
  selectionEnd = 0;
  textContent = "";
  setSelectionRange(start, end) {
    this.selectionStart = start;
    this.selectionEnd = end;
  }
}

test("read-only workspace ignores editor actions and paints incoming text", () => {
  const editor = new Node();
  const editorLines = new Node();
  const code = { innerHTML: "" };
  const editorHighlight = { firstElementChild: code };
  let edits = 0;
  const workspace = mountWorkspace({
    nodes: { editor, editorLines, editorHighlight },
    language: "javascript",
    readOnly: true,
    onEdit: () => edits++,
  });
  workspace.setValue("const n = 1;\nreturn n;");
  press(editor, "Tab");
  assert.equal(editor.value, "const n = 1;\nreturn n;");
  assert.equal(editor.readOnly, true);
  assert.equal(edits, 0);
  assert.equal(editorLines.textContent, "1\n2");
  assert.match(code.innerHTML, /const/);
  workspace.destroy();
});

test("workspace indentation calls onEdit and read-only run cannot execute", () => {
  const editor = new Node();
  const run = new Node();
  let edits = 0;
  let runs = 0;
  const workspace = mountWorkspace({
    nodes: { editor, run },
    onEdit: () => edits++,
    onRunTests: () => runs++,
  });
  press(editor, "Tab");
  assert.equal(editor.value, "    ");
  assert.equal(edits, 1);
  run.dispatchEvent(new Event("click"));
  assert.equal(runs, 1);
  workspace.setReadOnly(true);
  run.dispatchEvent(new Event("click"));
  assert.equal(runs, 1);
  workspace.destroy();
});

test("workspace Tab exit survives modifiers and resets on editing or blur", () => {
  const editor = new Node();
  const workspace = mountWorkspace({ nodes: { editor } });
  for (const modifier of ["Shift", "Control", "Alt", "AltGraph", "Meta"]) {
    assert.equal(press(editor, "Escape"), false);
    assert.equal(press(editor, modifier), false);
    assert.equal(press(editor, "Tab"), false);
    assert.equal(press(editor, "Tab"), true);
  }
  press(editor, "Escape");
  press(editor, "ArrowLeft");
  assert.equal(press(editor, "Tab"), true);
  for (const type of ["blur", "pointerdown", "beforeinput", "input"]) {
    press(editor, "Escape");
    editor.dispatchEvent(new Event(type));
    assert.equal(press(editor, "Tab"), !type.endsWith("input"), type);
    assert.equal(
      getEventListeners(editor, type).length,
      type.endsWith("input") ? 2 : 1,
    );
  }
  workspace.destroy();
  for (const type of ["blur", "pointerdown", "beforeinput", "input"])
    assert.equal(getEventListeners(editor, type).length, 0);
});

for (const [mac, key, shiftKey, redo] of [
  [false, "z", false, false],
  [true, "z", false, false],
  [false, "z", true, true],
  [true, "z", true, true],
  [false, "y", false, true],
]) {
  test(`controlled workspace resets Tab exit after ${mac ? "Meta" : "Control"}+${shiftKey ? "Shift+" : ""}${key}`, (t) => {
    stubGlobal(t, "document", new EventTarget());
    const editor = new Node();
    const history = createEditorHistory();
    const apply = (snapshot) => {
      editor.value = snapshot.value;
      editor.setSelectionRange(snapshot.start, snapshot.end);
    };
    const before = { value: "a", start: 1, end: 1 };
    const after = { value: "ab", start: 2, end: 2 };
    history.select("javascript", before);
    history.record(before, after);
    apply(redo ? history.undo() : after);
    let restored = 0;
    mountWorkspace({
      nodes: { editor },
      controller: {
        mac,
        editorHistory: history,
        finishEditorDrag() {},
        restoreEditorHistory(isRedo) {
          restored++;
          assert.equal(isRedo, redo);
          apply(isRedo ? history.redo() : history.undo());
        },
        applyEditorEdit: apply,
      },
    });
    press(editor, "Escape");
    press(editor, mac ? "Meta" : "Control");
    assert.equal(
      press(editor, key, { ctrlKey: !mac, metaKey: mac, shiftKey }),
      true,
    );
    assert.equal(restored, 1);
    const restoredText = redo ? after.value : before.value;
    assert.equal(editor.value, restoredText);
    assert.equal(press(editor, "Tab"), true);
    assert.deepEqual(editorSnapshot(editor), {
      value: `${restoredText}    `,
      start: restoredText.length + 4,
      end: restoredText.length + 4,
      direction: undefined,
    });
  });
}

test("controlled history events reset Tab exit before a controller callback", (t) => {
  stubGlobal(t, "document", new EventTarget());
  for (const type of ["beforeinput", "input"]) {
    for (const inputType of ["historyUndo", "historyRedo"]) {
      const editor = new Node();
      let calls = 0;
      let restored;
      mountWorkspace({
        nodes: { editor },
        controller: {
          finishEditorDrag() {},
          restoreEditorHistory(redo, repair) {
            calls++;
            // A controller may have no history to restore. Reset belongs to
            // the workspace and must already hold when this callback runs.
            restored = {
              redo,
              repair: Boolean(repair),
              tabHandled: press(editor, "Tab"),
            };
          },
          applyEditorEdit(next) {
            editor.value = next.value;
            editor.setSelectionRange(next.start, next.end);
          },
        },
      });
      press(editor, "Escape");
      const event = new Event(type, { cancelable: type === "beforeinput" });
      Object.assign(event, { inputType });
      editor.dispatchEvent(event);
      assert.equal(calls, 1);
      assert.deepEqual(restored, {
        redo: inputType === "historyRedo",
        repair: type === "input",
        tabHandled: true,
      });
      assert.equal(editor.value, "    ");
    }
  }
});

test("shared results panel renders runner progress and filters passing cases", async () => {
  const {
    renderWorkspaceResults,
    renderWorkspaceStatus,
    setWorkspaceResultsOpen,
  } = await import("../../web/workspace.js");
  const nodes = {
    resultsContent: { innerHTML: "" },
    resultsLabel: { textContent: "" },
    resultsFilter: { hidden: false },
    resultsBody: { hidden: true },
    resultsToggle: {
      setAttribute(name, value) {
        this[name] = value;
      },
    },
  };
  setWorkspaceResultsOpen(nodes, true);
  assert.equal(nodes.resultsBody.hidden, false);
  assert.equal(nodes.resultsToggle["aria-expanded"], "true");
  renderWorkspaceStatus(nodes, "compiling");
  assert.match(
    nodes.resultsContent.innerHTML,
    /Compiling with Compiler Explorer/,
  );
  assert.equal(nodes.resultsFilter.hidden, true);
  const summary = {
    passed: 1,
    total: 2,
    cases: [
      { label: "passing case", pass: true, timeMs: 1 },
      {
        label: "failing case",
        pass: false,
        input: "a",
        expected: "b",
        got: "c",
        timeMs: 2,
      },
    ],
  };
  renderWorkspaceResults(nodes, summary, { status: "done", hidePassed: true });
  assert.match(nodes.resultsLabel.textContent, /1.*2/);
  assert.match(nodes.resultsContent.innerHTML, /failing case/);
  assert.doesNotMatch(nodes.resultsContent.innerHTML, /passing case/);
  assert.match(nodes.resultsContent.innerHTML, /expected b/);
  assert.equal(nodes.resultsFilter.hidden, false);
  renderWorkspaceResults(nodes, { setupError: "compile failed", cases: [] });
  assert.equal(nodes.resultsFilter.hidden, true);
  assert.match(nodes.resultsContent.innerHTML, /compile failed/);
});
