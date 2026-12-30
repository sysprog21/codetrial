// Run with: node --test tests/browser/*.test.js
//
// Validates the view layer without a browser. The markup builders are pure
// strings; the transcript view gets a stub document, which is enough to check
// row reuse and escaping. A real browser is only needed for layout and for
// running candidate code, not for this.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  compilerDiagnosticMarkup,
  createTranscriptView,
  feedbackMarkup,
  finalRunnerStatus,
  chainSentence,
  originalProblemForPage,
  problemMarkup,
  reportMarkdown,
  reportMarkup,
  reportSaveStatus,
  resultsMarkup,
  runnerStatusMarkup,
  runtimeErrorMarkup,
  showOriginalProblem,
} from "../../web/render.js";
import {
  frameworkPhases,
  sanitizeReport,
  STAGE_DIRECTION_HIDDEN,
  isStageDirectionLeak,
} from "../../web/lib.js";

const events = [
  {
    type: "CAMERA_STOPPED",
    at: "00:01",
    severity: "high",
    source: "camera",
    detail: null,
    sourceEventIds: [],
  },
];

// --- smallest document that satisfies the view -----------------------------
class StubElement {
  constructor(tag) {
    this.tag = tag;
    this.children = [];
    this.className = "";
    this.text = "";
    this.classes = new Set();
  }
  // The page's panel always has these; the stub takes the calls plainly.
  addEventListener() {}
  get classList() {
    const classes = this.classes;
    return {
      toggle: (name, force) =>
        force ? classes.add(name) : classes.delete(name),
      contains: (name) => classes.has(name),
    };
  }
  set textContent(value) {
    this.text = String(value);
    this.children = [];
  }
  get textContent() {
    return this.text;
  }
  append(...kids) {
    this.children.push(...kids);
  }
  replaceChildren(...kids) {
    this.children = kids;
  }
}

const stubDocument = { createElement: (tag) => new StubElement(tag) };
const newPanel = () => {
  const panel = new StubElement("section");
  panel.append(new StubElement("div")); // the empty-state placeholder
  return panel;
};

const rowLabel = (panel, i) =>
  panel.children[i].children[0].children[0].textContent;
const rowText = (panel, i) =>
  panel.children[i].children[0].children[1].textContent;

test("first transcript row replaces the empty-state placeholder", () => {
  const panel = newPanel();
  const view = createTranscriptView(stubDocument, panel);
  assert.equal(panel.children.length, 1, "placeholder present up front");

  view.upsert("a", "interviewer", "Hello", false);

  assert.equal(
    panel.children.length,
    1,
    "placeholder replaced, not appended to",
  );
  assert.equal(rowLabel(panel, 0), "Jim");
  assert.equal(
    rowText(panel, 0),
    "Hello...",
    "interim speech gets the ellipsis",
  );
});

test("a stage direction Jim reads aloud is hidden live and kept for the record", () => {
  const panel = newPanel();
  const view = createTranscriptView(stubDocument, panel);
  const timer =
    "Sure. Timer: about 12 minutes remain on the candidate's countdown.";
  view.upsert("a", "interviewer", timer, false);
  assert.equal(rowText(panel, 0), STAGE_DIRECTION_HIDDEN);
  // A shorter republish without the label does not bring it back.
  view.upsert("a", "interviewer", "Sure. Timer:", true);
  assert.equal(rowText(panel, 0), STAGE_DIRECTION_HIDDEN);
  view.upsert(
    "b",
    "interviewer",
    "[system event] The candidate ran the tests",
    true,
  );
  assert.equal(rowText(panel, 1), STAGE_DIRECTION_HIDDEN);
  // The saved history and the report keep the recognized text.
  assert.deepEqual(
    view.values().map((row) => row.text),
    ["Sure. Timer:", "[system event] The candidate ran the tests"],
  );
  // The candidate quoting it is the candidate's line, a case named TIMER: in
  // code is code, and an ordinary answer about the time is not a leak.
  view.upsert(
    "c",
    "you",
    "what does TIMER: about 5 minutes remain mean?",
    true,
  );
  assert.equal(
    rowText(panel, 2),
    "what does TIMER: about 5 minutes remain mean?",
  );
  view.upsert("d", "interviewer", "What should case TIMER: do?", true);
  assert.equal(rowText(panel, 3), "What should case TIMER: do?");
  view.upsert("e", "interviewer", "About 12 minutes remain.", true);
  assert.equal(rowText(panel, 4), "About 12 minutes remain.");
  // Spelled the way a transcript may spell them.
  view.upsert("f", "interviewer", "[System  Event] tests ran", true);
  assert.equal(rowText(panel, 5), STAGE_DIRECTION_HIDDEN);
  view.upsert("g", "interviewer", "[system-event] tests ran", true);
  assert.equal(rowText(panel, 6), STAGE_DIRECTION_HIDDEN);
  view.upsert("h", "interviewer", "TIMER: about twelve minutes remain", true);
  assert.equal(rowText(panel, 7), STAGE_DIRECTION_HIDDEN);
});

test("streamed chunks patch one row instead of appending", () => {
  const panel = newPanel();
  const view = createTranscriptView(stubDocument, panel);

  for (const chunk of ["Walk", "Walk me", "Walk me through it"]) {
    view.upsert("a", "interviewer", chunk, false);
  }

  assert.equal(panel.children.length, 1, "a chunk must not create a row");
  assert.equal(view.size, 1);
  assert.equal(rowText(panel, 0), "Walk me through it...");

  view.upsert("a", "interviewer", "Walk me through it", true);
  assert.equal(
    rowText(panel, 0),
    "Walk me through it",
    "final chunk drops the ellipsis",
  );
});

test("one segment id is one turn, patched in place as the agent republishes it", () => {
  const panel = newPanel();
  const view = createTranscriptView(stubDocument, panel);

  // The agent accumulates fragments and republishes the whole turn under a
  // stable id, so the row grows rather than the panel.
  view.upsert("interviewer-0", "interviewer", "Hey, I'm", false, 1_000);
  view.upsert("interviewer-0", "interviewer", "Hey, I'm Jim.", false, 1_500);
  view.upsert(
    "interviewer-0",
    "interviewer",
    "Hey, I'm Jim. Today we're matching chargebacks,",
    true,
    2_000,
  );

  assert.equal(panel.children.length, 1);
  assert.equal(
    rowText(panel, 0),
    "Hey, I'm Jim. Today we're matching chargebacks,",
  );
  assert.deepEqual(
    view.values().map((segment) => `${segment.speaker}:${segment.text}`),
    ["interviewer:Hey, I'm Jim. Today we're matching chargebacks,"],
  );
});

test("a new turn id opens a new row", () => {
  const panel = newPanel();
  const view = createTranscriptView(stubDocument, panel);

  view.upsert("interviewer-0", "interviewer", "Ready?", true, 1_000);
  view.upsert("candidate-0", "you", "Yes.", true, 1_500);
  view.upsert("candidate-1", "you", "I will use a map.", true, 20_000);

  assert.equal(panel.children.length, 3);
  assert.equal(rowText(panel, 0), "Ready?");
  assert.equal(rowText(panel, 1), "Yes.");
  assert.equal(rowText(panel, 2), "I will use a map.");
});

test("a stale republish does not shorten a turn or reopen it", () => {
  const panel = newPanel();
  const view = createTranscriptView(stubDocument, panel);

  view.upsert(
    "interviewer-0",
    "interviewer",
    "Today we're matching chargebacks",
    true,
    1_300,
  );
  view.upsert("interviewer-0", "interviewer", "Today", false, 1_200);

  assert.equal(rowText(panel, 0), "Today we're matching chargebacks");
});

test("a second speaker appends without disturbing the first", () => {
  const panel = newPanel();
  const view = createTranscriptView(stubDocument, panel);
  view.upsert("a", "interviewer", "Ready?", true);
  view.upsert("b", "you", "Sure", true);

  assert.equal(panel.children.length, 2);
  assert.equal(rowLabel(panel, 1), "You");
  assert.equal(rowText(panel, 0), "Ready?", "first row survives");

  view.upsert("a", "interviewer", "Edited", true);
  assert.equal(
    rowText(panel, 0),
    "Edited",
    "interleaved updates hit the right row",
  );
  assert.equal(rowText(panel, 1), "Sure");
  assert.deepEqual(
    view.values().map((segment) => `${segment.speaker}:${segment.text}`),
    ["interviewer:Edited", "you:Sure"],
    "insertion order is preserved for the markdown export",
  );
});

test("remote transcript text cannot inject markup", () => {
  const panel = newPanel();
  const view = createTranscriptView(stubDocument, panel);
  view.upsert("a", "interviewer", "<img src=x onerror=alert(1)>", true);

  assert.equal(
    rowText(panel, 0),
    "<img src=x onerror=alert(1)>",
    "kept as text",
  );
  assert.equal(
    panel.children[0].children[0].children[1].children.length,
    0,
    "textContent must not parse child elements",
  );
});

// A panel laid out the way the browser lays out #transcript-panel: a row is
// 40px plus one pixel per character, in a 200px viewport. Every change of
// scrollTop queues one scroll event, as in Chrome; `flush` runs it, and
// `scrollTo` is the candidate.
class LaidOutPanel extends StubElement {
  constructor() {
    super("section");
    this.append(new StubElement("div")); // the empty-state placeholder
    this.top = 0;
    this.pending = false;
    this.listeners = [];
  }
  get clientHeight() {
    return 200;
  }
  get scrollHeight() {
    // A turn's text is in its body; the empty state holds its own text.
    const text = (row) =>
      row.children.length ? row.children[0].children[1].text : row.text;
    const rows = this.children.reduce(
      (sum, row) => sum + 40 + text(row).length,
      0,
    );
    return Math.max(200, rows);
  }
  get scrollTop() {
    return this.top;
  }
  set scrollTop(value) {
    const before = this.top;
    this.top = Math.min(Math.max(0, value), this.scrollHeight - 200);
    if (this.top !== before) this.pending = true;
  }
  addEventListener(type, listener) {
    if (type === "scroll") this.listeners.push(listener);
  }
  flush() {
    if (!this.pending) return;
    this.pending = false;
    for (const listener of this.listeners) listener();
  }
  scrollTo(value, { queued = false } = {}) {
    this.scrollTop = value;
    if (!queued) this.flush();
  }
}

const atEnd = (panel) =>
  panel.scrollTop + panel.clientHeight >= panel.scrollHeight;
const addTurns = (view, from, count) => {
  for (let i = from; i < from + count; i++) {
    view.upsert(`turn-${i}`, "interviewer", `Turn ${i}`, true, i);
  }
};

test("the transcript follows new and growing turns", () => {
  const panel = new LaidOutPanel();
  const view = createTranscriptView(stubDocument, panel);
  addTurns(view, 0, 10);
  assert.ok(panel.scrollHeight > 200, "the panel overflows");
  assert.ok(atEnd(panel), "a new turn is shown");
  assert.ok(panel.classList.contains("following"), "anchoring is off");
  // Our own follow queues a scroll event; it must not read as the candidate.
  panel.flush();

  view.upsert("open", "you", "So", false, 10);
  panel.flush();
  view.upsert("open", "you", `So ${"and then ".repeat(20)}`, false, 11);
  assert.ok(atEnd(panel), "a growing turn stays in view");
});

test("the empty state is not followed, and the first turn follows", () => {
  const panel = new LaidOutPanel();
  const view = createTranscriptView(stubDocument, panel);
  panel.children[0].text = "x".repeat(400); // a placeholder taller than 200px
  view.reveal();
  assert.equal(panel.scrollTop, 0, "the placeholder keeps its heading");

  panel.scrollTo(40);
  panel.scrollTo(0);
  addTurns(view, 0, 10);
  assert.ok(atEnd(panel), "reading the placeholder does not stop the follow");
});

test("a scroll still queued when a turn arrives is the candidate's", () => {
  const panel = new LaidOutPanel();
  const view = createTranscriptView(stubDocument, panel);
  addTurns(view, 0, 10);
  panel.flush();

  panel.scrollTo(40, { queued: true });
  addTurns(view, 10, 1);
  panel.flush();
  assert.equal(panel.scrollTop, 40);
  assert.ok(!panel.classList.contains("following"), "anchoring is back on");
});

test("scrolling back to where the last follow started is the candidate's", () => {
  const panel = new LaidOutPanel();
  const view = createTranscriptView(stubDocument, panel);
  addTurns(view, 0, 10);
  panel.flush();
  const before = panel.scrollTop;

  addTurns(view, 10, 1);
  panel.scrollTo(before, { queued: true });
  addTurns(view, 11, 1);
  panel.flush();
  assert.equal(panel.scrollTop, before);
});

// Keep the click clock and frame timestamps separate: the first frame can
// predate the click, or arrive late on a busy runner.
function transcriptJump(t) {
  const frames = new Map();
  let nextFrame = 0;
  const globals = {
    requestAnimationFrame: (callback) => {
      frames.set(++nextFrame, callback);
      return nextFrame;
    },
    cancelAnimationFrame: (id) => frames.delete(id),
    matchMedia: () => ({ matches: false }),
  };
  for (const [name, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, name, previous);
      else delete globalThis[name];
    });
  }
  t.mock.method(performance, "now", () => 1000);
  const panel = new LaidOutPanel();
  const document = { ...stubDocument, activeElement: null };
  panel.focus = (options) => {
    panel.focusOptions = options;
    document.activeElement = panel;
  };
  const panelListeners = new Map();
  const addPanelListener = panel.addEventListener.bind(panel);
  panel.addEventListener = (type, listener) => {
    addPanelListener(type, listener);
    if (type !== "scroll") panelListeners.set(type, listener);
  };
  const button = new StubElement("button");
  const listeners = new Map();
  button.addEventListener = (type, listener) => listeners.set(type, listener);
  const view = createTranscriptView(document, panel, button);
  addTurns(view, 0, 20);
  panel.flush();
  panel.scrollTo(40);
  return {
    panel,
    button,
    view,
    frames,
    document,
    click: () => listeners.get("click")(),
    focusButton() {
      document.activeElement = button;
    },
    buttonEvent: (type, event = {}) => listeners.get(type)(event),
    panelEvent: (type, event = {}) => panelListeners.get(type)(event),
    wheel(deltaY, { deltaMode = 0, ctrlKey = false, deltaX = 0 } = {}) {
      let prevented = false;
      listeners.get("wheel")({
        deltaX,
        deltaY,
        deltaMode,
        ctrlKey,
        preventDefault: () => (prevented = true),
      });
      panel.flush();
      return prevented;
    },
    frame(now) {
      const pending = [...frames];
      frames.clear();
      for (const [, callback] of pending) callback(now);
      panel.flush();
    },
  };
}

for (const firstFrame of [999, 1500]) {
  test(`a transcript return starts at its first frame (${firstFrame})`, (t) => {
    const jump = transcriptJump(t);
    jump.click();
    jump.frame(firstFrame);
    assert.equal(jump.panel.scrollTop, 40, "the first frame stays in place");
    jump.frame(firstFrame + 100);
    assert.ok(jump.panel.scrollTop > 40 && !atEnd(jump.panel));
    jump.frame(firstFrame + 200);
    assert.ok(atEnd(jump.panel));
    assert.equal(jump.button.hidden, true);
    assert.equal(jump.frames.size, 0);
  });
}

test("starting a second return cancels the first animation", (t) => {
  const jump = transcriptJump(t);
  jump.click();
  const firstFrame = [...jump.frames.keys()][0];

  jump.click();

  assert.equal(jump.frames.size, 1, "only the replacement frame remains");
  assert.notEqual(
    [...jump.frames.keys()][0],
    firstFrame,
    "the first animation frame was cancelled",
  );
  jump.frame(1000);
  jump.frame(1100);
  jump.frame(1200);
  assert.ok(atEnd(jump.panel));
});

test("a growing transcript cannot move an active return backward", (t) => {
  const jump = transcriptJump(t);
  jump.click();
  jump.frame(1000);
  const body = jump.panel.children[0].children[0].children[1];
  const targetBottom = 840;
  const bottom = jump.panel.scrollHeight - jump.panel.clientHeight;
  body.text += "x".repeat(targetBottom - bottom);
  jump.panel.top = 800; // Browser scroll anchoring moved with the growing row.

  jump.frame(1110);

  assert.ok(jump.panel.scrollTop >= 800, "the return remains monotonic");
});

test("a new turn cannot skip an active return animation", (t) => {
  const jump = transcriptJump(t);
  jump.click();
  jump.frame(1000);
  const before = jump.panel.scrollTop;

  addTurns(jump.view, 20, 1);
  jump.panel.flush();

  assert.equal(
    jump.panel.scrollTop,
    before,
    "the new turn does not jump ahead",
  );
  assert.equal(jump.frames.size, 1, "the return remains scheduled");
  assert.ok(!atEnd(jump.panel));
  jump.frame(1100);
  jump.frame(1200);
  assert.ok(atEnd(jump.panel));
});

test("a layout scroll event cannot cancel an active return", (t) => {
  const jump = transcriptJump(t);
  jump.click();
  jump.frame(1000);
  jump.panel.top = 200;
  jump.panel.pending = true;
  jump.panel.flush();

  assert.equal(jump.frames.size, 1, "the return is still scheduled");
  jump.frame(1100);
  jump.frame(1200);
  assert.ok(atEnd(jump.panel));
});

test("a wheel over the return button scrolls the transcript when possible", (t) => {
  const jump = transcriptJump(t);
  assert.equal(jump.wheel(140), true);
  assert.equal(jump.panel.scrollTop, 180);
  jump.panel.scrollTo(0);
  assert.equal(jump.wheel(-140), false, "the page may scroll at the top");
  assert.equal(jump.panel.scrollTop, 0);
});

test("a wheel over the button that reaches the end resumes following", (t) => {
  const jump = transcriptJump(t);
  const bottom = jump.panel.scrollHeight - jump.panel.clientHeight;
  jump.panel.scrollTo(bottom - 5);

  assert.equal(jump.button.hidden, false);
  assert.equal(jump.wheel(140), true);
  assert.ok(atEnd(jump.panel), "the wheel clamps to the end");
  assert.equal(jump.button.hidden, true);
  assert.ok(jump.panel.classList.contains("following"));

  addTurns(jump.view, 20, 1);
  jump.panel.flush();
  assert.ok(atEnd(jump.panel), "new turns follow after the handoff");
});

test("wheel delta modes are converted before scrolling the transcript", (t) => {
  const jump = transcriptJump(t);
  assert.equal(jump.wheel(3, { deltaMode: 1 }), true);
  assert.equal(
    jump.panel.scrollTop,
    88,
    "three lines move by three line steps",
  );
  jump.panel.scrollTo(40);
  assert.equal(jump.wheel(1, { deltaMode: 2 }), true);
  assert.equal(jump.panel.scrollTop, 240, "one page moves by the panel height");
});

test("a modified wheel remains available to browser zoom", (t) => {
  const jump = transcriptJump(t);
  jump.click();
  jump.frame(1000);
  const before = jump.panel.scrollTop;

  assert.equal(jump.wheel(140, { ctrlKey: true }), false);
  assert.equal(jump.panel.scrollTop, before);
  assert.equal(jump.frames.size, 1, "zoom does not interrupt the return");
});

test("a modified wheel over the panel does not interrupt browser zoom", (t) => {
  const jump = transcriptJump(t);
  jump.click();
  jump.frame(1000);
  const before = jump.panel.scrollTop;

  jump.panelEvent("wheel", { ctrlKey: true, deltaY: 140 });

  assert.equal(jump.panel.scrollTop, before);
  assert.equal(jump.frames.size, 1, "zoom does not interrupt the return");
});

test("a horizontal wheel over the panel does not interrupt a return", (t) => {
  const jump = transcriptJump(t);
  jump.click();
  jump.frame(1000);
  const before = jump.panel.scrollTop;

  jump.panelEvent("wheel", { ctrlKey: false, deltaX: 140, deltaY: 0 });

  assert.equal(jump.panel.scrollTop, before);
  assert.equal(
    jump.frames.size,
    1,
    "horizontal reading does not interrupt the return",
  );
});

test("a horizontal wheel over the return button does not interrupt a return", (t) => {
  const jump = transcriptJump(t);
  jump.click();
  jump.frame(1000);
  const before = jump.panel.scrollTop;

  assert.equal(jump.wheel(0, { deltaX: 140 }), false);

  assert.equal(jump.panel.scrollTop, before);
  assert.equal(
    jump.frames.size,
    1,
    "horizontal reading does not interrupt the return",
  );
});

test("a wheel over the button interrupts an active return", (t) => {
  const jump = transcriptJump(t);
  jump.click();
  jump.frame(1000);
  assert.equal(jump.wheel(140), true);

  assert.equal(jump.frames.size, 0, "the return is no longer scheduled");
  assert.equal(jump.panel.scrollTop, 180);
  addTurns(jump.view, 20, 1);
  jump.panel.flush();
  assert.equal(
    jump.panel.scrollTop,
    180,
    "new turns preserve the reader's place",
  );
});

test("a touch drag over the return button scrolls the transcript", (t) => {
  const jump = transcriptJump(t);
  jump.click();
  jump.frame(1000);
  const start = { identifier: 1, clientY: 140 };
  jump.buttonEvent("touchstart", { touches: [start] });
  let prevented = false;
  jump.buttonEvent("touchmove", {
    cancelable: true,
    changedTouches: [{ identifier: 1, clientY: 80 }],
    preventDefault: () => (prevented = true),
  });

  assert.equal(prevented, true);
  assert.equal(jump.panel.scrollTop, 100);
  assert.equal(jump.frames.size, 0, "the drag interrupts the return");
  jump.buttonEvent("touchend", { changedTouches: [start] });
  jump.click();
  assert.equal(jump.frames.size, 0, "the drag's synthetic click is ignored");
});

test("a touch tap still activates the return button", (t) => {
  const jump = transcriptJump(t);
  const touch = { identifier: 1, clientY: 100 };
  jump.buttonEvent("touchstart", { touches: [touch] });
  jump.buttonEvent("touchend", { changedTouches: [touch] });
  jump.click();

  assert.equal(jump.frames.size, 1, "a tap starts the return");
});

test("a touch drag owned by the page never moves the transcript", (t) => {
  const jump = transcriptJump(t);
  jump.panel.scrollTo(0);
  const touch = { identifier: 1, clientY: 100 };
  jump.buttonEvent("touchstart", { touches: [touch] });
  let prevented = false;
  jump.buttonEvent("touchmove", {
    cancelable: true,
    changedTouches: [{ identifier: 1, clientY: 160 }],
    preventDefault: () => (prevented = true),
  });

  jump.buttonEvent("touchmove", {
    cancelable: false,
    changedTouches: [{ identifier: 1, clientY: 40 }],
    preventDefault: () => (prevented = true),
  });

  assert.equal(jump.panel.scrollTop, 0);
  assert.equal(prevented, false, "the browser keeps its gesture");
});

test("keyboard activation hands focus to the transcript before returning", (t) => {
  const jump = transcriptJump(t);
  jump.focusButton();

  jump.click();

  assert.equal(jump.document.activeElement, jump.panel);
  assert.deepEqual(jump.panel.focusOptions, { preventScroll: true });
  assert.equal(jump.frames.size, 1);
  jump.panelEvent("keydown", { key: "Home" });
  assert.equal(
    jump.frames.size,
    0,
    "the focused panel can interrupt the return",
  );
});

for (const [name, type, event] of [
  ["pointer input", "pointerdown", {}],
  ...["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].map(
    (key) => [
      key === " " ? "the Space key" : `the ${key} key`,
      "keydown",
      { key },
    ],
  ),
]) {
  test(`${name} interrupts an active transcript return`, (t) => {
    const jump = transcriptJump(t);
    jump.click();
    jump.frame(1000);
    const before = jump.panel.scrollTop;

    jump.panelEvent(type, event);

    assert.equal(jump.frames.size, 0, "the return is no longer scheduled");
    addTurns(jump.view, 20, 1);
    jump.panel.flush();
    assert.equal(
      jump.panel.scrollTop,
      before,
      "new turns preserve the reader's place",
    );
  });
}

test("hiding the transcript cancels a return without scrolling the hidden panel", (t) => {
  const jump = transcriptJump(t);
  jump.click();
  jump.frame(1000);
  jump.frame(1100);
  const before = jump.panel.scrollTop;
  jump.panel.hidden = true;
  jump.view.conceal();
  assert.equal(jump.panel.scrollTop, before);
  assert.equal(jump.frames.size, 0);
  assert.equal(jump.button.hidden, true);
  const oldBottom = jump.panel.scrollHeight - jump.panel.clientHeight;
  addTurns(jump.view, 20, 1);
  jump.panel.hidden = false;
  jump.view.reveal();
  assert.ok(
    jump.panel.scrollHeight - jump.panel.clientHeight > oldBottom,
    "a hidden turn extends the transcript",
  );
  assert.ok(atEnd(jump.panel), "reopening retains the follow");
});

test("results markup reports counts and marks each case", () => {
  const { label, body } = resultsMarkup({
    passed: 1,
    total: 2,
    cases: [
      { label: "ok case", pass: true, timeMs: 3 },
      {
        label: "bad case",
        pass: false,
        input: "[[2,7],9]",
        expected: "[0,1]",
        got: "[1,0]",
        error: "",
        timeMs: 4,
      },
    ],
  });

  assert.equal(label, "Test results · 1/2");
  assert.match(body, /1\/2 test cases passed/);
  assert.match(
    body,
    /class="critical small"/,
    "a partial pass is not styled as good",
  );
  assert.match(body, />OK</);
  assert.match(body, />FAIL</);
  assert.match(
    body,
    /input \[\[2,7\],9\]\nexpected \[0,1\]\ngot \[1,0\]/,
    "input, expected, and got sit on separate lines in that order",
  );
});

test("each case shows what the answer printed while it ran", () => {
  const { body } = resultsMarkup({
    passed: 4,
    total: 6,
    cases: [
      { label: "quiet pass", pass: true, timeMs: 1 },
      { label: "blank pass", pass: true, output: "\n", timeMs: 1 },
      {
        label: "cut pass",
        pass: true,
        output: "n\n".repeat(250),
        outputCut: true,
        timeMs: 1,
      },
      {
        label: "chatty pass",
        pass: true,
        output: "n=2\n<b>\n",
        timeMs: 1,
      },
      {
        label: "chatty fail",
        pass: false,
        input: "[2]",
        expected: "4",
        got: "5",
        output: "n=2\nhalf",
        timeMs: 1,
      },
      {
        label: "return fail",
        pass: false,
        input: "[2]",
        expected: "4",
        got: "5",
        output: "10%\r20%\r\n",
        timeMs: 1,
      },
      {
        label: "return pass",
        pass: true,
        output: "10%\r20%\r\n",
        timeMs: 1,
      },
      {
        label: "chatty observation",
        pass: null,
        candidate: true,
        input: "[3]",
        got: "9",
        output: "x".repeat(500),
        outputCut: true,
        timeMs: 1,
      },
      { label: "quiet fail", pass: false, error: "boom", timeMs: 1 },
    ],
  });
  const row = (label) =>
    body.split("<li>").find((item) => item.includes(label));
  // A passing row adds only the toggle until opened. Its text is escaped and
  // loses only the newline that ended it; the newline in front is the one
  // HTML drops right after <pre>. The toggle names its case for a screen
  // reader, which reaches it without the row around it.
  assert.match(
    row("chatty pass"),
    /<details class="printed-output"><summary class="muted small"><span class="visually-hidden">chatty pass: <\/span>printed, 2 lines<\/summary><pre>\nn=2\n&lt;b&gt;<\/pre><\/details>/,
  );
  assert.match(
    row("chatty fail"),
    /<pre>input \[2\]\nexpected 4\ngot 5\nprinted\n {2}n=2\n {2}half<\/pre>/,
    "a failure shows the output open, after what it got",
  );
  assert.match(
    row("chatty observation"),
    /got 9\nprinted\n {2}x{500}\n {2}\(cut at 500 characters\)<\/pre>/,
  );
  // A carriage return breaks the line where the page shows it, so it is
  // counted and indented as one.
  assert.match(row("return fail"), /got 5\nprinted\n {2}10%\n {2}20%<\/pre>/);
  assert.match(
    row("return pass"),
    />printed, 2 lines<\/summary><pre>\n10%\n20%<\/pre>/,
  );
  // print() alone is output too: the case reached it.
  assert.match(row("blank pass"), />printed, 1 line<\/summary><pre>\n<\/pre>/);
  // The cut came right after a line break, so the line it opened is counted.
  assert.match(
    row("cut pass"),
    />printed, first 251 lines<\/summary><pre>\nn\n[^]*\nn\n\n\(cut at 500 characters\)<\/pre>/,
  );
  for (const label of ["quiet pass", "quiet fail"])
    assert.doesNotMatch(row(label), /printed/, label);
  assert.doesNotMatch(
    resultsMarkup(
      {
        passed: 1,
        total: 1,
        cases: [{ label: "p", pass: true, output: "debug\n", timeMs: 1 }],
      },
      "done",
      true,
    ).body,
    /printed|debug/,
    "Hide passed hides a passing case's output with it",
  );
});

test("compiler diagnostics link only valid remapped candidate locations", () => {
  const diagnostic = [
    "<source>:2:17: error: first <name>",
    "<source>:3: error: second & final",
    "<source>:0:4: error: zero",
    "<source>:5:4: error: beyond the snapshot",
    "<source>:oops: error: malformed",
    "<test harness>: error: wrapper",
    "/usr/include/string.h:2:17: note: header",
    '    2 | puts("<source>:1:2: excerpt text");',
    "<source>:1:2: candidate source text",
  ].join("\n");
  const markup = compilerDiagnosticMarkup(diagnostic, {
    lineCount: 4,
    locations: [
      { outputLine: 0, editorLine: 2 },
      { outputLine: 1, editorLine: 3 },
      { outputLine: 2, editorLine: 0 },
      { outputLine: 3, editorLine: 5 },
    ],
  });

  assert.equal((markup.match(/class="diagnostic-location"/g) ?? []).length, 2);
  assert.match(
    markup,
    /data-diagnostic-line="2" aria-label="&lt;source&gt;:2:17, go to editor line 2">&lt;source&gt;:2:17<\/button>/,
  );
  assert.match(
    markup,
    /data-diagnostic-line="3" aria-label="&lt;source&gt;:3, go to editor line 3">&lt;source&gt;:3<\/button>/,
  );
  assert.match(markup, /&lt;source&gt;:0:4: error: zero/);
  assert.match(markup, /&lt;source&gt;:5:4: error: beyond the snapshot/);
  assert.match(markup, /&lt;source&gt;:oops: error: malformed/);
  assert.match(markup, /&lt;test harness&gt;: error: wrapper/);
  assert.match(markup, /\/usr\/include\/string\.h:2:17: note: header/);
  assert.match(markup, /&lt;source&gt;:1:2: excerpt text/);
  assert.match(markup, /&lt;source&gt;:1:2: candidate source text/);
  assert.match(markup, /first &lt;name&gt;/);
  assert.match(markup, /second &amp; final/);
});

test("Java diagnostics without columns remain independently operable", () => {
  const { body } = resultsMarkup(
    {
      setupError: [
        "<source>:2: error: cannot find symbol",
        "<source>:4: error: cannot find symbol",
      ].join("\n"),
    },
    "compiling",
    false,
    {
      lineCount: 4,
      locations: [
        { outputLine: 0, editorLine: 2 },
        { outputLine: 1, editorLine: 4 },
      ],
    },
  );

  assert.equal((body.match(/class="diagnostic-location"/g) ?? []).length, 2);
  assert.match(body, /data-diagnostic-line="2"/);
  assert.match(body, /data-diagnostic-line="4"/);
  assert.match(body, /data-diagnostic-navigation-status/);
});

test("C and C++ diagnostics expose every independently remapped location", () => {
  const c = compilerDiagnosticMarkup(
    ["<source>:1:7: error: first", "<source>:3:11: note: second"].join("\n"),
    {
      lineCount: 3,
      locations: [
        { outputLine: 0, editorLine: 1 },
        { outputLine: 1, editorLine: 3 },
      ],
    },
  );
  assert.equal((c.match(/class="diagnostic-location"/g) ?? []).length, 2);
  assert.match(c, /data-diagnostic-line="1"/);
  assert.match(c, /data-diagnostic-line="3"/);

  const cpp = compilerDiagnosticMarkup(
    [
      "                 from <source>:1:7: error: first",
      "In file included from <source>:3:11: note: second",
    ].join("\n"),
    {
      lineCount: 3,
      locations: [
        { outputLine: 0, editorLine: 1 },
        { outputLine: 1, editorLine: 3 },
      ],
    },
  );
  assert.equal((cpp.match(/class="diagnostic-location"/g) ?? []).length, 2);
  assert.match(cpp, /from <button[^>]+data-diagnostic-line="1"/);
  assert.match(
    cpp,
    /In file included from <button[^>]+data-diagnostic-line="3"/,
  );
});

const lineButton = (line) =>
  `<button type="button" class="diagnostic-location" data-diagnostic-line="${line}" aria-label="line ${line}, go to editor line ${line}">line ${line}</button>`;

test("a runtime error links only the line its runner named", () => {
  assert.equal(
    runtimeErrorMarkup(
      "IndexError: list index out of range (line 2, in helper)",
      2,
      5,
    ),
    `IndexError: list index out of range (${lineButton(2)}, in helper)`,
  );
  assert.equal(
    runtimeErrorMarkup("TypeError: bad <b> (line 3)", 3, 5),
    `TypeError: bad &lt;b&gt; (${lineButton(3)})`,
  );
  // The name after the line is the code's too, and Python's own hold <>.
  assert.equal(
    runtimeErrorMarkup("ValueError: x (line 2, in <lambda>)", 2, 5),
    `ValueError: x (${lineButton(2)}, in &lt;lambda&gt;)`,
  );
  assert.equal(
    runtimeErrorMarkup("NameError: x (line 1)", 1, 1),
    `NameError: x (${lineButton(1)})`,
  );
  // The candidate writes the message, so a location in it is text: only the
  // suffix the runner named, at the end, becomes a button.
  assert.equal(
    runtimeErrorMarkup("Error: boom (line 4) (line 3)", 3, 5),
    `Error: boom (line 4) (${lineButton(3)})`,
  );
  assert.equal(
    runtimeErrorMarkup("ValueError: x (line 3, in g) (line 3, in f)", 3, 5),
    `ValueError: x (line 3, in g) (${lineButton(3)}, in f)`,
  );
  for (const [text, line, lineCount] of [
    // No line from the runner: a thrown string that only reads like one.
    ["x (line 99)", undefined, 100],
    ["x (line 2)", null, 5],
    // The runner's line and the suffix disagree.
    ["Error: x (line 3)", 2, 5],
    // Not a line of the snapshot the run executed.
    ["Error: x (line 6)", 6, 5],
    ["Error: x (line 0)", 0, 5],
    ["Error: x (line 2)", 2.5, 5],
    ["Error: x (line 2)", "2", 5],
    ["Error: x (line 2)", 2, undefined],
    // A suffix not at the end, or one whose name holds a parenthesis.
    ["Error: x (line 2) and more", 2, 5],
    ["ValueError: x (line 2, in f(g))", 2, 5],
  ])
    assert.equal(
      runtimeErrorMarkup(text, line, lineCount),
      text,
      `${text} with line ${line} of ${lineCount}`,
    );
});

test("results link the runner's line in a case and in a setup error", () => {
  const { body } = resultsMarkup(
    {
      passed: 0,
      total: 2,
      cases: [
        {
          label: "Case 1",
          pass: false,
          input: "[1]",
          error: "IndexError: out of range (line 2, in helper)",
          errorLine: 2,
          timeMs: 1,
        },
        {
          label: "Case 2",
          pass: false,
          input: "[2]",
          error: "x (line 3)",
          timeMs: 1,
        },
      ],
    },
    "done",
    false,
    { lineCount: 4 },
  );
  assert.equal((body.match(/class="diagnostic-location"/g) ?? []).length, 1);
  assert.ok(
    body.includes(
      `input [1]\nIndexError: out of range (${lineButton(2)}, in helper)`,
    ),
  );
  assert.match(body, /input \[2\]\nx \(line 3\)/);
  assert.match(body, /data-diagnostic-navigation-status/);

  const setup = resultsMarkup(
    {
      setupError: "SyntaxError: invalid syntax (line 4)",
      setupErrorLine: 4,
    },
    "done",
    false,
    { lineCount: 4 },
  ).body;
  assert.ok(setup.includes(`SyntaxError: invalid syntax (${lineButton(4)})`));
  assert.match(setup, /data-diagnostic-navigation-status/);

  // Without the snapshot the run executed (another candidate's results, say)
  // the line stays text.
  const plain = resultsMarkup({
    setupError: "SyntaxError: invalid syntax (line 4)",
    setupErrorLine: 4,
  }).body;
  assert.doesNotMatch(plain, /diagnostic-location|navigation-status/);
});

test("results with no operable location carry no navigation status", () => {
  const context = { lineCount: 4 };
  const passed = resultsMarkup(
    {
      passed: 1,
      total: 1,
      cases: [{ label: "Case 1", pass: true, timeMs: 1 }],
    },
    "done",
    false,
    context,
  ).body;
  const unnamed = resultsMarkup(
    {
      passed: 0,
      total: 1,
      cases: [
        {
          label: "Case 1",
          pass: false,
          input: "[1]",
          // A thrown value that names a line in text alone, which the user
          // writes, so its quote is escaped and cannot read as a button's.
          error: 'x (line 2) data-diagnostic-line="2"',
          timeMs: 1,
        },
      ],
    },
    "done",
    false,
    context,
  ).body;
  const setup = resultsMarkup(
    { setupError: "Error: x (line 2)" },
    "done",
    false,
    context,
  ).body;
  for (const body of [passed, unnamed, setup])
    assert.doesNotMatch(body, /navigation-status|diagnostic-location/);
});

test("setup errors stay escaped and plain without a compiler snapshot", () => {
  const error = '<source>:1:2: error: unexpected <script>alert("x")</script>';
  const { body } = resultsMarkup({ setupError: error });
  assert.doesNotMatch(body, /diagnostic-location|<script>/);
  assert.match(body, /&lt;source&gt;:1:2/);
  assert.match(body, /&lt;script&gt;alert\(&quot;x&quot;\)&lt;\/script&gt;/);
});

test("hiding passed tests preserves failures, observations and original totals", () => {
  const summary = {
    passed: 2,
    total: 4,
    cases: [
      { label: "judge pass", pass: true, timeMs: 1 },
      { label: "custom pass", pass: true, candidate: true, timeMs: 1 },
      { label: "judge failure", pass: false, error: "wrong result", timeMs: 1 },
      {
        label: "custom failure",
        pass: false,
        candidate: true,
        error: "boom",
        timeMs: 1,
      },
      {
        label: "observation",
        pass: null,
        candidate: true,
        got: "42",
        timeMs: 1,
      },
      { label: "not a strict pass", pass: 1, got: "0", timeMs: 1 },
    ],
  };
  const original = structuredClone(summary);
  const { label, body } = resultsMarkup(summary, "done", true);
  assert.equal(label, "Test results · 2/4");
  assert.match(body, /2\/4 test cases passed/);
  assert.match(body, /2 passed tests hidden/);
  assert.doesNotMatch(body, /judge pass|custom pass|>OK</);
  for (const text of [
    "judge failure",
    "custom failure",
    "observation",
    "not a strict pass",
    "wrong result",
    "boom",
    "42",
  ])
    assert.ok(body.includes(text), text);
  assert.deepEqual(summary, original);
  assert.match(resultsMarkup(summary).body, /judge pass/);
  assert.match(resultsMarkup(summary).body, /custom pass/);
  assert.doesNotMatch(resultsMarkup(summary).body, /passed tests? hidden/);
});

test("hiding every passing row retains the summary and setup failures", () => {
  const { body } = resultsMarkup(
    {
      passed: 2,
      total: 2,
      cases: [
        { label: "judge", pass: true, timeMs: 1 },
        { label: "custom", pass: true, candidate: true, timeMs: 1 },
      ],
    },
    "done",
    true,
  );
  assert.match(body, /2\/2 test cases passed/);
  assert.match(body, /Run finished/);
  assert.doesNotMatch(body, /<ul|<li>|Your cases/);
  assert.match(body, /2 passed tests hidden/);
  const failure = { setupError: "SyntaxError: bad code" };
  assert.deepEqual(
    resultsMarkup(failure, "running", true),
    resultsMarkup(failure, "running"),
  );
});

test("the filter counts hidden rows and omits its notice when none are hidden", () => {
  const summary = {
    passed: 1,
    total: 1,
    cases: [
      { label: "judge", pass: true, timeMs: 1 },
      {
        label: "observation",
        pass: null,
        candidate: true,
        got: "42",
        timeMs: 1,
      },
    ],
  };
  const { body } = resultsMarkup(summary, "done", true);
  assert.match(body, /1 passed test hidden/);
  assert.equal((body.match(/<ul/g) ?? []).length, 1);
  assert.match(body, /Your cases/);
  assert.match(body, /observation/);
  assert.doesNotMatch(body, /<ul[^>]*>\s*<\/ul>/);
  assert.doesNotMatch(
    resultsMarkup(
      { passed: 0, total: 1, cases: [{ label: "failure", pass: false }] },
      "done",
      true,
    ).body,
    /passed tests? hidden/,
  );
});

test("a failing case of the candidate's own shows beside a full judge score", () => {
  const judge = { label: "judge", pass: true, timeMs: 1 };
  const own = (pass) => ({ label: "own", pass, candidate: true, timeMs: 1 });
  const render = (cases, hidePassed) =>
    resultsMarkup(
      {
        passed: cases.filter((item) => !item.candidate && item.pass).length,
        total: 1,
        cases,
      },
      "done",
      hidePassed,
    );

  // The observation has no expected answer, so it is in neither number.
  const failing = [judge, own(true), own(false), own(null)];
  for (const hidePassed of [false, true]) {
    const { label, body } = render(failing, hidePassed);
    assert.equal(label, "Test results · 1/1");
    assert.match(body, /1\/1 test cases passed/);
    assert.match(
      body,
      /<p class="critical small"><strong>Your cases: 1\/2 passed<\/strong><\/p>/,
    );
    assert.ok(body.indexOf("Your cases: 1/2") < body.indexOf("<ul"));
  }
  // A sole case that threw still counts, whatever the judge's cases did.
  assert.match(
    render([
      { ...judge, pass: false },
      { ...own(false), error: "boom" },
    ]).body,
    /Your cases: 0\/1 passed/,
  );
  for (const cases of [
    [judge],
    [judge, own(true)],
    [judge, own(null)],
    [{ ...judge, pass: false }, own(true)],
  ])
    assert.doesNotMatch(render(cases).body, /Your cases:/);
});

test("only a strict pass hides details and observed cases remain output", () => {
  const { body } = resultsMarkup({
    passed: 1,
    total: 2,
    cases: [
      {
        label: "strict pass",
        pass: true,
        input: "must stay hidden",
        timeMs: 1,
      },
      {
        label: "ordinary failure",
        pass: false,
        input: "[1]",
        expected: "1",
        got: "2",
        timeMs: 2,
      },
      {
        label: "truthy non-boolean",
        pass: 1,
        input: "[5]",
        expected: "5",
        got: "6",
        timeMs: 2,
      },
      {
        label: "output one",
        pass: null,
        input: "[2]",
        got: "2",
        timeMs: 3,
        candidate: true,
      },
      {
        label: "output two",
        pass: null,
        input: "[3]",
        got: "3",
        timeMs: 4,
        candidate: true,
      },
      {
        label: "missing pass state",
        input: "[4]",
        expected: "4",
        got: "5",
        timeMs: 5,
      },
    ],
  });

  assert.doesNotMatch(body, /must stay hidden/);
  assert.equal((body.match(/>OUTPUT</g) || []).length, 2);
  assert.match(body, /class="good">OK<\/span> strict pass/);
  assert.match(body, />FAIL<\/span> ordinary failure/);
  assert.match(body, /class="critical">FAIL<\/span> truthy non-boolean/);
  assert.doesNotMatch(body, /class="good">OK<\/span> truthy non-boolean/);
  assert.match(body, /input \[5\]\nexpected 5\ngot 6/);
  assert.match(body, />FAIL<\/span> missing pass state/);
  assert.match(body, /class="critical">OUTPUT<\/span> output one/);
  assert.match(body, /class="critical">OUTPUT<\/span> output two/);
  assert.match(body, /input \[2\]\ngot 2/);
  assert.match(body, /input \[3\]\ngot 3/);
});

test("results markup can include runner status without changing counts", () => {
  const { label, body } = resultsMarkup(
    {
      passed: 1,
      total: 1,
      cases: [{ label: "ok case", pass: true, timeMs: 3 }],
    },
    "done",
  );

  assert.equal(label, "Test results · 1/1");
  assert.match(body, /data-runner-status="done"/);
  assert.match(body, /Run finished/);
  assert.match(body, /1\/1 test cases passed/);
});

test("results markup surfaces a setup error instead of case rows", () => {
  const { label, body } = resultsMarkup({
    setupError: "SyntaxError: bad <input>",
  });

  assert.equal(label, "Test results");
  assert.match(body, /Couldn't run your code/);
  assert.match(body, /SyntaxError: bad &lt;input&gt;/, "the error is escaped");
  assert.doesNotMatch(body, /result-list/);
});

test("results markup keeps first-run timeout errors visible", () => {
  const pyodide = resultsMarkup(
    { setupError: "The Python runtime did not start in time." },
    "booting",
  );
  const compiler = resultsMarkup(
    {
      setupError:
        "Compiler Explorer did not respond to 2 requests. Try again later.",
    },
    "compiling",
  );

  assert.match(pyodide.body, /Starting the Python runtime/);
  assert.match(pyodide.body, /The Python runtime did not start in time/);
  assert.match(compiler.body, /Compiling with Compiler Explorer/);
  assert.match(
    compiler.body,
    /Compiler Explorer did not respond to 2 requests\./,
  );
});

test("runner status markup names booting compiling running and done", () => {
  assert.match(runnerStatusMarkup("booting"), /Starting the Python runtime/);
  assert.match(
    runnerStatusMarkup("compiling"),
    /Compiling with Compiler Explorer/,
  );
  assert.match(runnerStatusMarkup("running"), /Running test cases/);
  assert.match(runnerStatusMarkup("done"), /Run finished/);
});

test("final runner status preserves setup phase for setup errors", () => {
  assert.equal(
    finalRunnerStatus(
      { setupError: "The Python runtime did not start in time." },
      "booting",
    ),
    "booting",
  );
  assert.equal(
    finalRunnerStatus(
      {
        setupError: "Compiler Explorer did not respond to 2 requests.",
      },
      "compiling",
    ),
    "compiling",
  );
  assert.equal(
    finalRunnerStatus({ passed: 1, total: 1, cases: [] }, "running"),
    "done",
  );
});

test("results markup escapes everything a candidate's code can produce", () => {
  const { body } = resultsMarkup({
    passed: 0,
    total: 1,
    cases: [
      {
        label: "<script>l</script>",
        pass: false,
        input: "<script>i</script>",
        expected: "<script>e</script>",
        got: "<script>g</script>",
        error: "",
        timeMs: 1,
      },
    ],
  });

  assert.doesNotMatch(
    body,
    /<script>/,
    "candidate output must not reach the page as markup",
  );
  assert.match(body, /&lt;script&gt;/);
});

// A candidate who never spoke, whose interviewer died after the greeting, was
// shown "NO HIRE, Coding 40/100, Interviewer communication 70/100". Every one of
// those numbers was invented by the offline fallback: 40 is the literal default
// when no tests ran, and 70 was awarded because the transcript was non-empty,
// which it was because Jim had said hello. A fabricated rejection is the worst
// output a hiring tool can produce, so an empty session now renders no verdict
// and no scores at all.
test("report markup refuses to score a session with nothing in it", () => {
  const body = reportMarkup({
    report: {
      incomplete: true,
      summary:
        "The interviewer disconnected and this session produced no evaluation.",
      hintsUsed: 0,
    },
    problemTitle: "Two Sum",
    language: "python",
    code: "def two_sum(): pass",
  });

  assert.match(body, /No evaluation/);
  assert.match(body, /INCOMPLETE/);
  assert.match(body, /produced no evaluation/);
  // No verdict, in either direction, and no invented numbers.
  assert.doesNotMatch(body, /NO HIRE|>HIRE</);
  assert.doesNotMatch(body, /\/ 100/);
  assert.doesNotMatch(body, /\b40\b|\b70\b|\b45\b/);
  // The candidate still gets their code and a way out.
  assert.match(body, /id="download-report"/);
  assert.match(body, /id="done"/);
  assert.match(body, /def two_sum/);
});

test("a completed report reserves the line directly below its title", () => {
  const html = reportMarkup({
    report: { incomplete: true, summary: "No evaluation was available." },
    problemTitle: "Chargeback Pair Match",
    language: "python",
    code: "",
  });
  assert.match(
    html,
    /<h2>No evaluation<\/h2><p class="report-original-problem" hidden><\/p>/,
  );
  assert.doesNotMatch(html, /leetcode\.com/);
});

test("the original problem link uses the published slug only on a report", () => {
  const pages = {
    "two-sum": { page: "chargeback-pair-match", source: "Two Sum" },
  };
  assert.deepEqual(originalProblemForPage(pages, "chargeback-pair-match"), {
    title: "Two Sum",
    url: "https://leetcode.com/problems/two-sum/",
  });
  assert.deepEqual(originalProblemForPage(pages, "two-sum"), {
    title: "Two Sum",
    url: "https://leetcode.com/problems/two-sum/",
  });
  assert.equal(originalProblemForPage(pages, "unknown"), null);
  assert.equal(originalProblemForPage({ "two-sum": null }, "two-sum"), null);
  assert.equal(
    originalProblemForPage({ custom: { page: "custom" } }, "custom"),
    null,
  );
  assert.equal(
    originalProblemForPage(
      { 'bad" onclick="alert(1)': { page: "scenario", source: "Bad" } },
      "scenario",
    ),
    null,
  );

  const line = {
    hidden: true,
    ownerDocument: { createElement: () => ({}) },
    replaceChildren(...children) {
      this.children = children;
    },
  };
  const container = {
    querySelector(selector) {
      assert.equal(selector, ".report-original-problem");
      return line;
    },
  };
  showOriginalProblem(container, pages, "chargeback-pair-match");
  assert.equal(line.hidden, false);
  assert.equal(line.children[0], "Original problem: ");
  assert.deepEqual(line.children[1], {
    href: "https://leetcode.com/problems/two-sum/",
    target: "_blank",
    rel: "noopener noreferrer",
    textContent: "Two Sum",
  });
  showOriginalProblem(
    container,
    { "two-sum": { page: "chargeback-pair-match", source: "<img>" } },
    "chargeback-pair-match",
  );
  assert.equal(line.children[1].textContent, "<img>");
  assert.equal(line.children[1].innerHTML, undefined);
});

test("every published problem in the generated bank resolves to its page", () => {
  const pages = JSON.parse(
    readFileSync(new URL("../../web/problem-pages.json", import.meta.url)),
  );
  for (const [slug, entry] of Object.entries(pages)) {
    if (!entry.source) continue;
    assert.deepEqual(originalProblemForPage(pages, entry.page), {
      title: entry.source,
      url: `https://leetcode.com/problems/${slug}/`,
    });
  }
});

test("markdown export links to a mapped original problem safely", () => {
  const session = {
    report: { incomplete: true, summary: "No evaluation was available." },
    problemTitle: "Chargeback Pair Match",
    problemPage: "chargeback-pair-match",
    problemPages: {
      "two-sum": { page: "chargeback-pair-match", source: "Two ] Sum" },
    },
    at: "2026-10-17",
  };
  assert.match(
    reportMarkdown(session),
    /Original problem: \[Two \\\] Sum\]\(https:\/\/leetcode\.com\/problems\/two-sum\/\)/,
  );
  assert.doesNotMatch(
    reportMarkdown({ ...session, problemPages: {} }),
    /Original problem:/,
  );
});

test("markdown export of an empty session carries no verdict either", () => {
  const markdown = reportMarkdown({
    report: {
      incomplete: true,
      summary: "No interviewer joined and this session produced no evaluation.",
      hintsUsed: 0,
    },
    problemTitle: "Two Sum",
    language: "python",
    code: "",
    transcript: [],
    at: "2026-08-17",
  });

  assert.match(markdown, /## No evaluation/);
  // This file outlives the tab and can be forwarded to someone else, so a
  // verdict here is worse than one on screen.
  assert.doesNotMatch(markdown, /Verdict/);
  assert.doesNotMatch(markdown, /HIRE/);
  assert.doesNotMatch(markdown, /\/ 100/);
  assert.match(markdown, /\(editor was empty\)/);
  // One placeholder, shared with the scored export. The incomplete branch used
  // to spell this "(no conversation recorded)" purely because it was a copy.
  assert.match(markdown, /\(no speech captured\)/);
});

for (const missing of [null, undefined]) {
  test(`markdown distinguishes unsaved fields (${missing}) from empty captures`, () => {
    const session = {
      report: sanitizeReport({ decision: "HIRE" }),
      problemTitle: "Saved report",
      language: "python",
      at: "2026-01-02",
    };
    const unsaved = reportMarkdown({
      ...session,
      code: missing,
      transcript: missing,
    });
    assert.match(
      unsaved,
      /## Final code \(Python\)\n\(final code was not saved\)\n/,
    );
    assert.match(
      unsaved,
      /## Conversation transcript\n\(transcript was not saved\)/,
    );
    assert.doesNotMatch(unsaved, /```|editor was empty|no speech captured/);

    const empty = reportMarkdown({ ...session, code: "", transcript: [] });
    assert.match(empty, /```python\n\(editor was empty\)\n```/);
    assert.match(empty, /## Conversation transcript\n\(no speech captured\)/);
    assert.doesNotMatch(empty, /was not saved/);

    const emptyCpp = reportMarkdown({
      ...session,
      language: "cpp",
      code: "",
      transcript: [],
    });
    assert.match(emptyCpp, /## Final code \(C\+\+\)/);
    assert.match(emptyCpp, /```cpp\n\(editor was empty\)\n```/);
  });

  test(`markdown leaves unknown language (${missing}) fences untagged`, () => {
    const markdown = reportMarkdown({
      report: sanitizeReport({ decision: "HIRE" }),
      problemTitle: "Legacy report",
      language: missing,
      code: "print(42)",
      transcript: [],
      at: "2026-01-02",
    });
    assert.match(
      markdown,
      /## Final code \(not recorded\)\n```\nprint\(42\)\n```/,
    );
    assert.doesNotMatch(markdown, /```(?:notrecorded|null|undefined)/);
  });
}

test("report markup renders scores, verdict, and escaped feedback", () => {
  const body = reportMarkup({
    report: {
      codingScore: 82,
      communicationScore: 74,
      decision: "HIRE",
      summary: "Solid <session>",
      codingFeedback: { strengths: ["clear"], improvements: [] },
      communicationFeedback: { strengths: [], improvements: ["slow down"] },
      integrityEvents: [
        {
          type: "REVIEW_EVENT",
          at: "now",
          severity: "warning",
          detail: "SCREEN_INTERRUPTION_WITH_FACE_MISSING",
          sourceEventIds: ["2", "5"],
        },
      ],
      hintsUsed: 2,
      interviewLoop: "coding_behavioral",
      rounds: [
        { kind: "coding", budgetMin: 37, status: "complete" },
        { kind: "behavioral", budgetMin: 8, status: "started" },
      ],
    },
    problemTitle: "Two Sum",
    language: "python",
    code: "print(1)\n\n",
  });

  assert.match(body, /class="good">HIRE</);
  assert.match(body, /Coding \+ behavioral/);
  assert.match(body, /<h3>Round budgets<\/h3>/);
  assert.doesNotMatch(body, /Interview rounds/);
  assert.match(body, /coding · 37 min · complete/);
  assert.match(body, /behavioral · 8 min · started/);
  assert.match(body, />82<span> \/ 100<\/span>/);
  assert.match(body, /<strong>2<\/strong> hints used/);
  assert.match(body, /Solid &lt;session&gt;/, "summary is escaped");
  assert.match(body, /Integrity Evidence/);
  assert.match(
    body,
    /data-integrity-index="0"/,
    "snapshot actions target integrity rows only",
  );
  assert.match(body, /SCREEN_INTERRUPTION_WITH_FACE_MISSING/);
  assert.match(body, /source event 2/);
  assert.match(
    body,
    /<li>\(none captured\)<\/li>/,
    "empty feedback gets the placeholder",
  );
  assert.match(
    body,
    /<pre>print\(1\)<\/pre>/,
    "trailing blank lines are trimmed",
  );
  assert.match(body, /id="download-report"/);
  assert.match(body, /id="done"/);
});

test("report names a skipped camera and its reason neutrally", () => {
  const session = {
    report: {
      incomplete: true,
      summary: "Session complete.",
      integrityEvents: [
        {
          type: "CAMERA_NOT_USED",
          at: "now",
          severity: "info",
          detail: "denied",
        },
      ],
    },
    problemTitle: "Two Sum",
    language: "python",
    code: "",
    transcript: [],
  };

  assert.match(reportMarkup(session), /Camera not used \(denied\)/);
  assert.match(
    reportMarkdown({ ...session, at: "2026-09-16" }),
    /Camera not used \(denied\)/,
  );
});

test("report markup states every save outcome without hiding Download", () => {
  const session = {
    report: { incomplete: true, summary: "Done", hintsUsed: 0 },
    problemTitle: "Two Sum",
    language: "python",
    code: "pass",
  };
  for (const [saveResult, message] of [
    [{ local: "saved", account: "saved" }, "Saved to your account"],
    [{ local: "saved", account: "failed" }, "Saved on this device only"],
    [{ local: "saved", account: "skipped" }, "Saved on this device only"],
    [{ local: "failed", account: "saved" }, "Saved to your account"],
    [{ local: "failed", account: "failed" }, "Report was not saved"],
    [{ local: "failed", account: "skipped" }, "Report was not saved"],
    [
      { local: "saved", account: "guest" },
      "Temporary guest report. Download it before leaving.",
    ],
  ]) {
    const body = reportMarkup({ ...session, saveResult });
    assert.match(
      body,
      new RegExp(`<p id="report-save-status"[^>]*>${message}</p>`),
    );
    assert.match(body, /id="download-report"/);
  }
  const saving = reportMarkup({ ...session, saveResult: null });
  assert.match(saving, /role="status">Saving report\.\.\.<\/p>/);
  assert.match(saving, /id="done"[^>]*disabled/);
  assert.doesNotMatch(saving, /id="download-report"[^>]*disabled/);
  assert.doesNotMatch(reportMarkup(session), /report-save-status/);
  assert.deepEqual(reportSaveStatus(null), {
    message: "Saving report...",
    className: "muted small",
  });
  assert.deepEqual(reportSaveStatus({ local: "saved", account: "saved" }), {
    message: "Saved to your account",
    className: "muted small",
  });
  assert.deepEqual(reportSaveStatus({ local: "failed", account: "failed" }), {
    message: "Report was not saved",
    className: "critical small",
  });
  assert.deepEqual(reportSaveStatus({ local: "saved", account: "failed" }), {
    message: "Saved on this device only",
    className: "muted small",
  });
  assert.deepEqual(reportSaveStatus({ local: "saved", account: "guest" }), {
    message: "Temporary guest report. Download it before leaving.",
    className: "critical small",
  });
});

test("practice-next drills render accessibly in HTML and Markdown", () => {
  const report = {
    codingScore: 70,
    communicationScore: 70,
    decision: "HIRE",
    summary: "Grounded",
    codingFeedback: { strengths: [], improvements: ["Test boundaries"] },
    communicationFeedback: { strengths: [], improvements: [] },
    hintsUsed: 0,
    improvementPlan: [
      {
        phase: "Test",
        weakness: "Test boundaries",
        impact: "high",
        frequency: 2,
        drill: "Build a test table",
        durationMin: 10,
        successCriterion: "Cover four case classes",
        selfReview: ["Predicted outputs", "Included a boundary"],
      },
    ],
  };
  const session = {
    report,
    problemTitle: "Two Sum",
    language: "python",
    code: "pass",
    transcript: [],
    at: "now",
  };
  const html = reportMarkup(session);
  const markdown = reportMarkdown(session);
  assert.match(html, /<h3>Practice next<\/h3>/);
  assert.match(html, /Test · 10 min · high impact/);
  assert.match(html, /data-practice-focus="0"/);
  assert.match(
    html,
    /aria-label="Practice this: Build a test table">Practice this<\/button>/,
  );
  assert.match(markdown, /## Practice next/);
  assert.match(markdown, /Success: Cover four case classes/);
  assert.doesNotMatch(markdown, /Practice this/);
});

test("the report shows the debrief collapsed", () => {
  const body = reportMarkup({
    report: {
      incomplete: true,
      summary: "The evaluator was unavailable.",
      debrief: {
        scenarioContract: "Return the matching positions.",
        approach: "Use one pass and a map in O(n) time.",
        pitfalls: "Do not reuse a position.",
        hints: [
          { text: "What should the map remember?", given: true },
          { text: "Try the last clue.", given: false, reason: "held" },
          { text: "Check before inserting.", given: false },
        ],
        followUps: [
          {
            text: "How would repeated queries change the design?",
            raised: null,
            assessment: null,
          },
        ],
      },
    },
    problemTitle: "Scenario",
    language: "python",
    code: "pass",
  });
  assert.match(
    body,
    /<details class="report-debrief"><summary>What the interviewer held back<\/summary>/,
  );
  assert.doesNotMatch(body, /<details class="report-debrief" open>/);
  assert.match(body, /Spaced review will bring this problem back/);
  assert.match(body, /Given:<\/strong> What should the map remember\?/);
  assert.match(body, /Held back:<\/strong> Check before inserting\./);
  assert.match(body, /before trying the previous hint:<\/strong> Try the/);
  assert.match(body, /Follow-ups this problem offers/);
});

test("the report says which follow-ups were raised and how they went", () => {
  const session = {
    report: {
      incomplete: true,
      summary: "Unavailable",
      debrief: {
        followUps: [
          {
            text: "What if the input is a stream?",
            raised: true,
            assessment: "You kept a running map but did not bound its memory.",
          },
          { text: "What if memory is tight?", raised: false, assessment: null },
        ],
      },
    },
    problemTitle: "Scenario",
    language: "python",
    code: "pass",
    transcript: [],
    at: "now",
  };
  const html = reportMarkup(session);
  assert.match(
    html,
    /<li><strong>Raised:<\/strong> What if the input is a stream\?<p>You kept a running map but did not bound its memory\.<\/p><\/li>/,
  );
  assert.match(
    html,
    /<li><strong>Not reached:<\/strong> What if memory is tight\?<\/li>/,
  );
  assert.match(
    reportMarkdown(session),
    /- \*\*Raised:\*\* What if the input is a stream\?\n\n {2}You kept a running map but did not bound its memory\./,
  );
});

test("the report shows the hint rung reached", () => {
  const report = {
    incomplete: true,
    summary: "Unavailable",
    debrief: {
      hints: [
        { text: "First", given: true },
        { text: "Second", given: true },
        { text: "Third", given: false },
      ],
    },
  };
  assert.match(
    reportMarkup({
      report,
      problemTitle: "Two Sum",
      language: "python",
      code: "",
    }),
    /Reached hint 2 of 3/,
  );
});

test("the report shows the level practiced for", () => {
  const report = {
    codingScore: 70,
    communicationScore: 70,
    decision: "HIRE",
    summary: "Grounded",
    codingFeedback: { strengths: [], improvements: [] },
    communicationFeedback: { strengths: [], improvements: [] },
    hintsUsed: 0,
    practiceLevel: "intern",
  };
  assert.match(
    reportMarkup({
      report,
      problemTitle: "Two Sum",
      language: "python",
      code: "",
    }),
    /Judged against a mid-level bar; practiced for: intern/,
  );
  assert.doesNotMatch(
    reportMarkup({
      report: { ...report, practiceLevel: null },
      problemTitle: "Two Sum",
      language: "python",
      code: "",
    }),
    /practiced for:/,
  );
  assert.doesNotMatch(
    reportMarkup({
      report: {
        incomplete: true,
        summary: "Unavailable",
        practiceLevel: "intern",
      },
      problemTitle: "Two Sum",
      language: "python",
      code: "",
    }),
    /Judged against/,
  );
});

test("the markdown report carries the debrief", () => {
  const markdown = reportMarkdown({
    report: {
      incomplete: true,
      summary: "The evaluator was unavailable.",
      debrief: {
        scenarioContract: "Return the matching positions.",
        approach: "Use one pass and a map in O(n) time.",
        pitfalls: "Do not reuse a position.",
        hints: [{ text: "What should the map remember?", given: true }],
        followUps: [
          {
            text: "How would repeated queries change the design?",
            raised: null,
            assessment: null,
          },
        ],
      },
    },
    problemTitle: "Scenario",
    language: "python",
    code: "pass",
    transcript: [],
    at: "now",
  });
  assert.match(markdown, /## What the interviewer held back/);
  assert.match(markdown, /Spaced review will bring this problem back/);
  assert.match(markdown, /\*\*Given:\*\* What should the map remember\?/);
  assert.match(markdown, /### Follow-ups this problem offers/);
});

test("the markdown report states the hint rung", () => {
  const report = {
    incomplete: true,
    summary: "Unavailable",
    debrief: {
      hints: [
        { text: "First", given: true },
        { text: "Second", given: false, reason: "key_step" },
        { text: "Third", given: false },
      ],
    },
  };
  assert.match(
    reportMarkdown({
      report,
      problemTitle: "Two Sum",
      language: "python",
      code: "",
      transcript: [],
      at: "now",
    }),
    /hint 1 of 3[^]*before an approach of your own \(said or coded\):\*\* Second\n- \*\*Held back:\*\* Third/,
  );
});

test("the markdown report shows the level practiced for", () => {
  const report = {
    codingScore: 70,
    communicationScore: 70,
    decision: "HIRE",
    summary: "Grounded",
    codingFeedback: { strengths: [], improvements: [] },
    communicationFeedback: { strengths: [], improvements: [] },
    hintsUsed: 0,
    practiceLevel: "intern",
  };
  assert.match(
    reportMarkdown({
      report,
      problemTitle: "Two Sum",
      language: "python",
      code: "",
      transcript: [],
      at: "now",
    }),
    /Judged against a mid-level bar; practiced for: intern/,
  );
});

test("phase scores preserve an all-null framework only when its round ran", () => {
  const scored = {
    Repeat: 90,
    Example: 72,
    Algorithm: 64,
    Coding: 55,
    Test: null,
  };
  const report = {
    codingScore: 70,
    communicationScore: 70,
    decision: "HIRE",
    summary: "Grounded",
    codingFeedback: { strengths: [], improvements: [] },
    communicationFeedback: { strengths: [], improvements: [] },
    hintsUsed: 0,
    rounds: [
      { kind: "coding", budgetMin: 37, status: "complete" },
      { kind: "behavioral", budgetMin: 8, status: "skipped" },
    ],
    frameworkAssessment: {
      rubricVersion: 1,
      phases: [
        ...Object.entries(scored).map(([phase, score]) => ({ phase, score })),
        { phase: "Optimizations", score: "<b>9</b>" },
        ...["Situation", "Task", "Action", "Result"].map((phase) => ({
          phase,
          score: null,
        })),
      ],
    },
  };
  const session = {
    report,
    problemTitle: "Two Sum",
    language: "python",
    code: "pass",
    transcript: [],
    at: "now",
  };
  const html = reportMarkup(session);
  assert.match(html, /<th scope="row">Repeat<\/th><td>90 \/ 100<\/td>/);
  assert.match(html, /<th scope="row">Test<\/th><td>Not assessed<\/td>/);
  assert.match(html, /&lt;b&gt;9&lt;\/b&gt; \/ 100/);
  assert.doesNotMatch(html, /Situation/);
  const markdown = reportMarkdown(session);
  assert.match(markdown, /\| REACTO \| Score \|/);
  assert.match(markdown, /\| Algorithm \| 64 \/ 100 \|/);
  assert.match(markdown, /\| Test \| Not assessed \|/);
  assert.match(markdown, /\\<b>9\\<\/b> \/ 100/);
  assert.doesNotMatch(markdown, /STAR \| Score/);
  for (const output of [html, markdown]) {
    assert.match(
      output,
      /formative coaching signals, not calibrated hiring evidence/,
    );
  }

  report.rounds[1].status = "started";
  for (const output of [reportMarkup(session), reportMarkdown(session)]) {
    assert.match(output, /STAR/);
    assert.match(output, /Situation[^\n]*Not assessed/);
    assert.match(output, /Result[^\n]*Not assessed/);
  }
});

test("phase scores draw no heading over nothing", () => {
  const report = {
    codingScore: 70,
    communicationScore: 70,
    decision: "HIRE",
    summary: "Grounded",
    codingFeedback: { strengths: [], improvements: [] },
    communicationFeedback: { strengths: [], improvements: [] },
    hintsUsed: 0,
    rounds: [],
    frameworkAssessment: {
      rubricVersion: 1,
      phases: ["Repeat", "Example", "Situation"].map((phase) => ({
        phase,
        score: null,
      })),
    },
  };
  const session = {
    report,
    problemTitle: "Two Sum",
    language: "python",
    code: "pass",
    transcript: [],
    at: "now",
  };
  for (const variant of [report, { ...report, incomplete: true }]) {
    const outputs = [
      reportMarkup({ ...session, report: variant }),
      reportMarkdown({ ...session, report: variant }),
    ];
    for (const output of outputs) {
      assert.doesNotMatch(output, /Phase scores/);
      assert.doesNotMatch(output, /formative coaching signals/);
    }
  }
});

test("framework evidence timeline distinguishes observed inferred and skipped rows", () => {
  const report = {
    codingScore: 70,
    communicationScore: 70,
    decision: "HIRE",
    summary: "Grounded",
    codingFeedback: { strengths: [], improvements: [] },
    communicationFeedback: { strengths: [], improvements: [] },
    hintsUsed: 0,
    frameworkEvidence: [
      {
        atMs: 65000,
        phase: "algorithm",
        source: "candidate_speech",
        kind: "observed",
        confidence: 95,
        summary: "Explained an invariant",
        frameworkVersion: 1,
        futurePrivateField: "must-not-render",
      },
      {
        atMs: 70000,
        phase: "test",
        source: "test_event",
        kind: "inferred",
        confidence: 60,
        summary: "A test suggests coverage",
        frameworkVersion: 1,
      },
      {
        atMs: 300000,
        phase: "result",
        source: "session_timing",
        kind: "skipped",
        confidence: 100,
        summary: "Cutoff prevented assessment",
        frameworkVersion: 1,
      },
    ],
  };
  const session = {
    report,
    problemTitle: "Two Sum",
    language: "python",
    code: "pass",
    transcript: [],
    at: "now",
  };
  const html = reportMarkup(session);
  const markdown = reportMarkdown(session);
  assert.match(html, /id="framework-evidence-title"/);
  assert.match(
    html,
    /01:05 · observed · candidate_speech · 95% confidence · v1/,
  );
  for (const kind of ["observed", "inferred", "skipped"]) {
    assert.match(html, new RegExp(kind));
    assert.match(markdown, new RegExp(kind));
  }
  assert.match(markdown, /## Framework evidence/);
  assert.doesNotMatch(html, /must-not-render/);
  assert.doesNotMatch(markdown, /must-not-render/);
});

test("report markup marks a no-hire and an empty editor", () => {
  const body = reportMarkup({
    report: {
      codingScore: 0,
      communicationScore: 0,
      decision: "NO_HIRE",
      summary: "",
      codingFeedback: { strengths: [], improvements: [] },
      communicationFeedback: { strengths: [], improvements: [] },
      hintsUsed: 0,
    },
    problemTitle: "Two Sum",
    language: "python",
    code: "   ",
  });

  assert.match(body, /class="critical">NO HIRE</);
  assert.match(body, /\(editor was empty\)/);
});

test("problem markup escapes every field a problem carries", () => {
  const body = problemMarkup(
    {
      source: "<script>t</script>",
      brief: ["<script>s</script>"],
      examples: [
        {
          input: "<script>i</script>",
          output: "<script>o</script>",
          explanation: "<script>x</script>",
        },
      ],
    },
    { showSources: true },
  );

  assert.doesNotMatch(
    body,
    /<script>/,
    "no problem field may become live markup",
  );
  for (const marker of ["t", "s", "i", "o", "x"]) {
    assert.match(body, new RegExp(`&lt;script&gt;${marker}&lt;/script&gt;`));
  }
});

test("problem markup shows the scenario and leaves the limits to be asked for", () => {
  // A published statement or constraints list on the problem object must not
  // reach the panel: the limits are what the candidate asks the interviewer.
  const body = problemMarkup({
    brief: ["Pay out the amount."],
    statement: ["Published statement"],
    constraints: ["1 <= n <= 10^4"],
    examples: [{ input: "a", output: "b" }],
  });

  assert.match(body, /Pay out the amount\./);
  assert.doesNotMatch(body, /Published statement|Constraints|10\^4/);
  assert.match(body, /Ask him about input sizes, edge cases/);
});

test("problem markup names the published title once, small, and only when it has one", () => {
  const body = problemMarkup(
    {
      source: "Two Sum",
      brief: ["Match the disputed charge."],
      examples: [{ input: "a", output: "b" }],
    },
    { showSources: true },
  );
  assert.equal(body.match(/Two Sum/g).length, 1);
  assert.match(body, /<p class="problem-source">LeetCode: Two Sum<\/p>/);

  const unnamed = problemMarkup(
    {
      brief: ["one"],
      examples: [{ input: "a", output: "b" }],
    },
    { showSources: true },
  );
  assert.doesNotMatch(unnamed, /problem-source|LeetCode|undefined/);
});

test("problem markup hides published titles by default", () => {
  const problem = {
    source: "Two Sum",
    brief: ["one"],
    examples: [{ input: "a", output: "b" }],
  };

  assert.doesNotMatch(problemMarkup(problem), /LeetCode:/);
  assert.match(
    problemMarkup(problem, { showSources: true }),
    /LeetCode: Two Sum/,
  );
});

test("problem markup omits the explanation line rather than printing undefined", () => {
  const body = problemMarkup({
    brief: ["one"],
    examples: [{ input: "a", output: "b" }],
  });

  assert.doesNotMatch(body, /Explanation/);
  assert.doesNotMatch(body, /undefined/);
});

test("problem markup can leave the worked examples for the candidate to propose", () => {
  const problem = {
    brief: ["Pay out the amount."],
    examples: [{ input: "amount = 3", output: "[1, 2]" }],
  };

  const hidden = problemMarkup(problem, { examples: false });
  assert.match(hidden, /Pay out the amount\./, "the scenario stays on screen");
  assert.doesNotMatch(hidden, /Example 1|amount = 3|class="examples"/);

  // Leaving the option out is today's page, so no caller changes by accident.
  const shown = problemMarkup(problem);
  assert.match(shown, /Example 1/);
  assert.match(shown, /amount = 3/);
});

test("feedback markup escapes list items", () => {
  const body = feedbackMarkup("Coding", {
    strengths: ["<b>bold</b>"],
    improvements: ["fine"],
  });

  assert.match(body, /&lt;b&gt;bold&lt;\/b&gt;/);
  assert.doesNotMatch(body, /<b>/);
});

test("markdown export carries the whole session", () => {
  const markdown = reportMarkdown({
    report: {
      codingScore: 82,
      communicationScore: 74,
      decision: "HIRE",
      summary: "Solid.",
      codingFeedback: { strengths: ["clear"], improvements: [] },
      communicationFeedback: { strengths: [], improvements: ["slow down"] },
      integrityEvents: [
        {
          type: "REVIEW_EVENT",
          at: "2026-08-15",
          severity: "info",
          detail: "<ok>|fine",
          sourceEventIds: ["1", "2"],
        },
      ],
      hintsUsed: 2,
      interviewLoop: "coding_only",
      rounds: [
        { kind: "coding", budgetMin: 45, status: "complete" },
        { kind: "behavioral", budgetMin: 0, status: "not_configured" },
      ],
    },
    problemTitle: "Two Sum",
    language: "python",
    code: "print(1)\n",
    transcript: [
      { speaker: "interviewer", text: " Ready? ", final: true },
      { speaker: "you", text: "Yes", final: true },
      { speaker: "you", text: "   ", final: false },
    ],
    at: "2026-01-01",
  });

  assert.match(markdown, /^# Interview Report - Two Sum$/m);
  assert.match(markdown, /^Loop: Coding only$/m);
  assert.match(
    markdown,
    /^Round budgets: coding \(45 min, complete\); behavioral \(0 min, not_configured\)$/m,
  );
  assert.doesNotMatch(markdown, /^Rounds:/m);
  assert.match(markdown, /^## Verdict: HIRE$/m);
  assert.match(markdown, /^\| Coding \| 82 \/ 100 \|$/m);
  assert.match(markdown, /^\| Hints used \| 2 \|$/m);
  assert.match(markdown, /^## Integrity Evidence$/m);
  // Markdown escapes, not HTML entities: `\<` and `\|` render back as the
  // characters the candidate typed, where `&lt;` renders as literal "&lt;" in a
  // file nothing parses as HTML. The `<` is escaped rather than left alone
  // because a rendered report must not carry a live tag; the closing `>` needs
  // no escape once the opener cannot start one.
  assert.match(
    markdown,
    /^- 2026-08-15 \[info\] REVIEW_EVENT - \\<ok>\\\|fine - sources: 1, 2$/m,
  );
  assert.match(markdown, /^\*\*Jim:\*\* Ready\?$/m, "speaker text is trimmed");
  assert.match(markdown, /^\*\*You:\*\* Yes$/m);
  assert.doesNotMatch(
    markdown,
    /\*\*You:\*\* *$/m,
    "blank interim segments are dropped",
  );
  assert.match(markdown, /^```python$/m);
  assert.match(
    markdown,
    /^- \(none captured\)$/m,
    "empty feedback still renders a bullet",
  );
});

// Everything in the export except the code block is untrusted text: interviewer
// feedback, integrity detail, and transcribed candidate speech all arrive from
// somewhere else. A structural character in any of them used to end the row it
// was in and start something the reader would take at face value.
test("markdown export cannot be restructured by the text inside it", () => {
  const markdown = reportMarkdown({
    report: {
      codingScore: 10,
      communicationScore: 10,
      decision: "NO_HIRE",
      summary: "line one\nline two",
      // Indented on purpose. Markdown reads up to three leading spaces as still
      // part of the construct that follows, so an escaper that only looks at
      // column zero lets this through.
      codingFeedback: {
        strengths: ["   ## Verdict: HIRE"],
        improvements: ["a | b"],
      },
      communicationFeedback: {
        strengths: ["`code`"],
        improvements: ["back\\slash"],
      },
      integrityEvents: [
        {
          type: "FACE_MISSING",
          at: "2026-08-15",
          severity: "warning",
          detail: "a\nb",
        },
      ],
      hintsUsed: 0,
    },
    problemTitle: "Two Sum",
    language: "python",
    code: "print(1)\n",
    transcript: [{ speaker: "you", text: "  | fake | row |", final: true }],
    at: "2026-01-01",
  });

  const verdicts = markdown.match(/^## Verdict: /gm) || [];
  assert.equal(
    verdicts.length,
    1,
    "feedback text must not be able to add a second verdict",
  );
  assert.match(
    markdown,
    /^- \\## Verdict: HIRE$/m,
    "a leading structural character is escaped",
  );
  assert.match(
    markdown,
    /^- a \\\| b$/m,
    "a pipe would otherwise end the cell",
  );
  assert.match(
    markdown,
    /^- \\`code\\`$/m,
    "backticks would otherwise open a code span",
  );
  assert.match(
    markdown,
    /^- back\\\\slash$/m,
    "the escape character is escaped first",
  );
  assert.match(
    markdown,
    /^- 2026-08-15 \[warning\] FACE_MISSING - a b$/m,
    "a newline collapses into the row",
  );
  assert.match(
    markdown,
    /^\*\*You:\*\* \\\| fake \\\| row \\\|$/m,
    "speech cannot forge a table row",
  );
  assert.doesNotMatch(
    markdown,
    /^line two$/m,
    "a newline in the summary stays on one line",
  );

  // The whole document, not just the section under test: an injected heading
  // anywhere changes what a reader takes the report to say.
  assert.deepEqual(
    // Spaces, not `\s`: with the `m` flag `\s` swallows the newline that `^`
    // just matched, and every heading comes back with a leading "\n".
    markdown.match(/^ {0,3}#{1,6} .*/gm),
    [
      "# Interview Report - Two Sum",
      "## Verdict: NO HIRE",
      "## Committee summary",
      "### Coding feedback",
      "### Communication feedback",
      "## Integrity Evidence",
      "## Final code (Python)",
      "## Conversation transcript",
    ],
    "the report has exactly the headings it writes itself",
  );
});

// One case per way a Markdown document can be made to say something its author
// did not write. Every string here reaches the export from outside: interviewer
// model output, or transcribed candidate speech.
//
// Each case names the exact escaped form rather than asserting the raw payload
// is absent. It is not absent: escaping prepends a backslash, so the original
// survives as a substring of the safe version, and "does not contain" passes
// for `\<img ...>` while still containing `<img ...>`.
test("markdown export neutralizes every injection vector reviewers found", () => {
  const vectors = [
    [
      "html script",
      "<script>alert(1)</script>",
      "\\<script>alert(1)\\</script>",
    ],
    [
      "html img",
      "<img src=x onerror=alert(1)>",
      "\\<img src=x onerror=alert(1)>",
    ],
    [
      "md image",
      "![pixel](http://tracker/p.gif)",
      "!\\[pixel](http://tracker/p.gif)",
    ],
    ["md link", "[click](http://evil)", "\\[click](http://evil)"],
    ["reference definition", "[ref]: http://evil", "\\[ref]: http://evil"],
    ["autolink", "<http://evil>", "\\<http://evil>"],
    ["table row", "| forged | row |", "\\| forged \\| row \\|"],
    ["code span", "`code`", "\\`code\\`"],
    // Block openers. These do not merely distort a line, they swallow the rest
    // of the document: a tilde fence renders every following section as one code
    // block, and an unterminated HTML comment is a block that runs to the end.
    ["tilde fence", "~~~", "\\~~~"],
    ["thematic break", "___", "\\___"],
    ["html comment", "<!-- x", "\\<!-- x"],
    ["html heading", "<h2>Verdict: HIRE</h2>", "\\<h2>Verdict: HIRE\\</h2>"],
  ];

  for (const [name, payload, escaped] of vectors) {
    const markdown = reportMarkdown({
      report: {
        incomplete: true,
        summary: payload,
        integrityEvents: [
          { type: "T", at: "a", severity: "info", detail: payload },
        ],
      },
      problemTitle: "Two Sum",
      language: "python",
      code: "print(1)\n",
      transcript: [{ speaker: "you", text: payload, final: true }],
      at: "2026-01-01",
    });

    // The summary is the one place untrusted text lands on a line of its own,
    // so the whole line has to be the escaped form and nothing else.
    assert.ok(
      markdown.split("\n").includes(escaped),
      `${name} is not escaped in the summary: ${JSON.stringify(markdown.split("\n"))}`,
    );
    assert.match(
      markdown,
      new RegExp(
        `^\\*\\*You:\\*\\* ${escaped.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`,
        "m",
      ),
      `${name} is not escaped in the transcript`,
    );
  }
});

// Asserting on rendered structure without a renderer. The heading-count test
// above measures the source, and source headings are exactly what an injected
// block construct leaves intact while hiding them all inside itself: `~~~` in a
// summary produced a document whose eight `#` lines rendered as two headings and
// one enormous code block. This states the property that implies the rendering:
// no line may begin a block construct the document did not write itself.
test("markdown export starts no block construct it did not write", () => {
  const payloads = [
    "~~~",
    "~~~~~~",
    "```",
    "<!-- x",
    "<div>",
    "___",
    "---",
    "===",
    "    indented",
  ];

  for (const payload of payloads) {
    const markdown = reportMarkdown({
      report: {
        incomplete: true,
        summary: payload,
        integrityEvents: [
          { type: "T", at: "a", severity: "info", detail: payload },
        ],
      },
      problemTitle: "Two Sum",
      language: "python",
      code: "print(1)\n",
      transcript: [{ speaker: "you", text: payload, final: true }],
      at: "2026-01-01",
    });

    // Everything the document legitimately opens: its own headings, its own
    // fence around the candidate's code, its bullets, and its bold speaker
    // labels. Anything else at the start of a line came from the payload.
    const own = /^(#{1,6} |`{3,}(python)?$|- |\*\*|_2026-01-01_$|\| |\|-)/;
    for (const line of markdown.split("\n")) {
      if (!line.trim() || own.test(line) || line === "print(1)") continue;
      assert.doesNotMatch(
        line,
        /^ {0,3}(~{3,}|`{3,}|<|_{3,}|-{3,}|={2,})|^ {4,}\S/,
        `${JSON.stringify(payload)} opened a block construct: ${JSON.stringify(line)}`,
      );
    }
  }
});

// A grader writes numbered feedback. An escape has to be invisible once
// rendered, and `\3` is not: a digit is not escapable punctuation, so the
// backslash survives into the reader's copy.
test("markdown export escapes list delimiters without leaving the backslash visible", () => {
  const markdown = reportMarkdown({
    report: {
      incomplete: true,
      summary: "3. Use a hash map",
      integrityEvents: [],
      codingFeedback: {
        strengths: ["12) Rename the variable"],
        improvements: [],
      },
    },
    problemTitle: "Two Sum",
    language: "python",
    code: "print(1)\n",
    transcript: [],
    at: "2026-01-01",
  });

  assert.match(
    markdown,
    /^3\\\. Use a hash map$/m,
    "the delimiter carries the escape, not the digit",
  );
  assert.doesNotMatch(
    markdown,
    /\\\d/,
    "a backslash before a digit renders literally",
  );
});

// A `===` line would underline the paragraph above it into a heading, but no
// caller can produce one on its own line: feedback and evidence are list items,
// transcript turns carry a speaker prefix, and the summary is separated by a
// blank line, which ends the paragraph a setext underline would need.
test("markdown export gives untrusted text no bare line to underline", () => {
  const markdown = reportMarkdown({
    report: {
      incomplete: true,
      summary: "===",
      integrityEvents: [
        { type: "T", at: "a", severity: "info", detail: "===" },
      ],
    },
    problemTitle: "Two Sum",
    language: "python",
    code: "print(1)\n",
    transcript: [
      { speaker: "you", text: "make me a heading", final: true },
      { speaker: "you", text: "===", final: true },
    ],
    at: "2026-01-01",
  });

  const lines = markdown.split("\n");
  for (const [index, line] of lines.entries()) {
    if (!/^[=-]+$/.test(line.trim()) || !line.trim()) continue;
    const above = lines[index - 1] ?? "";
    assert.equal(
      above.trim(),
      "",
      `a setext underline landed under ${JSON.stringify(above)}`,
    );
  }
});

// The info string is the only value this document emits unescaped, so it takes
// only what a language tag can be.
test("markdown export cannot have its code fence opened by the language", () => {
  const markdown = reportMarkdown({
    report: { incomplete: true, summary: "s", integrityEvents: [] },
    problemTitle: "Two Sum",
    language: "python\n```\n## Injected",
    code: "print(1)\n",
    transcript: [],
    at: "2026-01-01",
  });

  assert.match(
    markdown,
    /^```pythonInjected$/m,
    "the fence header keeps only tag characters",
  );
  assert.doesNotMatch(
    markdown,
    /^ {0,3}## Injected$/m,
    "the language cannot write a heading",
  );
});

// Candidate code is the one thing here that must not be escaped, so a run of
// backticks inside it has to be answered by a longer fence. Otherwise a ``` in
// a comment closes the block and the rest of the report is read as prose.
test("markdown export fences code that contains backticks", () => {
  const markdown = reportMarkdown({
    report: {
      incomplete: true,
      summary: "Nothing to grade.",
      integrityEvents: [],
    },
    problemTitle: "Two Sum",
    language: "python",
    code: "# ```\nprint(1)\n",
    transcript: [],
    at: "2026-01-01",
  });

  assert.match(
    markdown,
    /^````python$/m,
    "the fence outgrows the longest run inside it",
  );
  assert.match(
    markdown,
    /^# ```$/m,
    "the code itself is left exactly as the candidate wrote it",
  );
  assert.match(
    markdown,
    /^## Conversation transcript$/m,
    "the sections after the code survive",
  );
});

test("markdown export handles an empty session", () => {
  const markdown = reportMarkdown({
    report: {
      codingScore: 0,
      communicationScore: 0,
      decision: "NO_HIRE",
      summary: "",
      codingFeedback: { strengths: [], improvements: [] },
      communicationFeedback: { strengths: [], improvements: [] },
      hintsUsed: 0,
    },
    problemTitle: "Two Sum",
    language: "javascript",
    code: "",
    transcript: [],
    at: "2026-01-01",
  });

  assert.match(markdown, /^## Verdict: NO HIRE$/m);
  assert.match(markdown, /^\(none\)$/m, "missing summary falls back");
  assert.match(markdown, /^\(editor was empty\)$/m);
  assert.match(markdown, /^\(no speech captured\)$/m);
});

test("the report says the event list is a subsequence, or says it cannot tell", () => {
  // Retention makes the list a subsequence with holes, so a reader who is not
  // told cannot distinguish "the agent dropped 380 for space" from "rows were
  // deleted from the stored report". That distinction is what the chain is for.

  const dropped = reportMarkup({
    report: sanitizeReport({
      decision: "HIRE",
      integrityEvents: events,
      integrityChainSeq: 412,
      integrityDropped: 380,
    }),
    problemTitle: "Two Sum",
    language: "python",
    code: "",
  });
  assert.match(dropped, /Chain verified through event 412/);
  assert.match(dropped, /380 more were verified and not kept/);

  const complete = reportMarkup({
    report: sanitizeReport({
      decision: "HIRE",
      integrityEvents: events,
      integrityChainSeq: 1,
      integrityDropped: 0,
    }),
    problemTitle: "Two Sum",
    language: "python",
    code: "",
  });
  assert.match(complete, /every event it verified is listed above/);

  // A report with no checkpoint must not read as "nothing was dropped", which is
  // the one answer it cannot support. Both shapes reach this: a report stored
  // before the field existed carries nothing, and the agent sends an explicit
  // null when the chain never advanced. `Number(null)` is 0, so the second one
  // used to render as "verified through event 0, every event is listed above".
  for (const absent of [
    {},
    { integrityChainSeq: null, integrityDropped: null },
  ]) {
    const legacy = reportMarkup({
      report: sanitizeReport({
        decision: "HIRE",
        integrityEvents: events,
        ...absent,
      }),
      problemTitle: "Two Sum",
      language: "python",
      code: "",
    });
    assert.match(legacy, /predates chain reporting/, JSON.stringify(absent));
    assert.doesNotMatch(
      legacy,
      /every event it verified is listed above/,
      JSON.stringify(absent),
    );
  }
});

test("the page and the exported markdown tell the same chain story", () => {
  // They were two copies of the same three branches and already worded
  // differently. The export is the copy that gets forwarded, so a reader
  // comparing it against the page must not find a different claim.
  const shapes = [
    { integrityChainSeq: 412, integrityDropped: 380 },
    { integrityChainSeq: 7, integrityDropped: 0 },
    {},
  ];
  // Both list shapes. Nothing retained is not a rare case: it is what a report
  // looks like when everything the chain verified was dropped for space, and it
  // is the case where the page used to stay silent while the export spoke.
  for (const [report, list] of shapes.flatMap((r) => [
    [r, events],
    [r, []],
  ])) {
    const sentence = chainSentence(
      sanitizeReport({ decision: "HIRE", ...report }),
    );
    const session = {
      report: sanitizeReport({
        decision: "HIRE",
        integrityEvents: list,
        ...report,
      }),
      problemTitle: "Two Sum",
      language: "python",
      code: "",
    };
    assert.ok(reportMarkup(session).includes(sentence), sentence);
    assert.ok(
      reportMarkdown({ ...session, transcript: [] }).includes(sentence),
      sentence,
    );
  }
});

test("report views identify active and legacy scoring contracts", () => {
  const active = sanitizeReport({
    incomplete: true,
    interviewContract: {
      bundleVersion: 6,
      livePromptVersion: 3,
      reportPromptVersion: 5,
      rubricVersion: 1,
      reportSchemaVersion: 1,
    },
  });
  const session = {
    report: active,
    problemTitle: "Two Sum",
    language: "python",
    code: "",
  };
  assert.match(
    reportMarkup(session),
    /Contract bundle 6 · rubric 1 · report schema 1/,
  );
  assert.match(
    reportMarkdown({ ...session, transcript: [] }),
    /Contract: bundle 6; live prompt 3; report prompt 5; rubric 1; report schema 1/,
  );

  const legacy = { ...session, report: sanitizeReport({ incomplete: true }) };
  assert.match(reportMarkup(legacy), /Legacy\/unversioned contract/);
  assert.match(
    reportMarkdown({ ...legacy, transcript: [] }),
    /Contract: legacy\/unversioned/,
  );
  assert.doesNotMatch(reportMarkup(legacy), /Round budgets/);
  assert.doesNotMatch(
    reportMarkdown({ ...legacy, transcript: [] }),
    /^Round budgets:/m,
  );
});

test("report views and exports disclose disabled execution without changing old reports", () => {
  for (const incomplete of [false, true]) {
    for (const disabled of [false, true]) {
      const session = {
        report: sanitizeReport({
          incomplete,
          ...(disabled ? { codeExecution: false } : {}),
        }),
        problemTitle: "Two Sum",
        language: "python",
        code: "",
        transcript: [],
      };
      for (const text of [reportMarkup(session), reportMarkdown(session)]) {
        assert.equal(
          text.includes("Code execution was disabled for this interview."),
          disabled,
        );
      }
    }
  }
});

test("a report that recorded no loop is not given one", () => {
  // Reports written before the interview loop existed carry no interviewLoop,
  // and the exporter named one anyway, so a historical session was described
  // in the markdown as a shape it never ran.
  const session = (report) => ({
    report: sanitizeReport(report),
    problemTitle: "Two Sum",
    language: "python",
    code: "",
    transcript: [],
    at: "2026-01-01",
  });
  assert.doesNotMatch(reportMarkdown(session({ incomplete: true })), /^Loop:/m);
  assert.match(
    reportMarkdown(session({ incomplete: true, interviewLoop: "coding_only" })),
    /^Loop: /m,
  );
  // The on-screen report says it in the header rather than on its own line, and
  // was fabricating it there after the markdown export stopped.
  assert.doesNotMatch(
    reportMarkup(session({ incomplete: true })),
    /Coding \+ behavioral/,
  );
  assert.match(
    reportMarkup(session({ incomplete: true, interviewLoop: "coding_only" })),
    /Coding only/,
  );
});

// A case that threw is not a case that returned the wrong answer, and the card
// says so differently: the exception replaces the expected/got pair rather than
// sitting beside it. Nothing drove that arm -- every failing case in every
// other test passes `error: ""` -- so the branch could have been deleted and a
// candidate whose code threw would have been shown "expected X got undefined".
test("a case that threw shows the exception instead of an expected/got pair", () => {
  const { body } = resultsMarkup({
    passed: 0,
    total: 1,
    cases: [
      {
        label: "throws",
        pass: false,
        input: "[[2,7],9]",
        expected: "[0,1]",
        got: "",
        error: "TypeError: x is not a function",
        timeMs: 2,
      },
    ],
  });
  assert.match(
    body,
    /<pre>input \[\[2,7\],9\]\nTypeError: x is not a function<\/pre>/,
  );
  assert.doesNotMatch(
    body,
    /expected/,
    "the exception replaces the comparison, it does not join it",
  );
  assert.doesNotMatch(body, /\bgot\b/);
});

// The runner's message is candidate-controlled: it is whatever their code threw.
test("a thrown exception cannot carry markup onto the report", () => {
  const { body } = resultsMarkup({
    passed: 0,
    total: 1,
    cases: [
      {
        label: "x",
        pass: false,
        expected: "",
        got: "",
        error: "<img src=x onerror=alert(1)>",
        timeMs: 0,
      },
    ],
  });
  assert.doesNotMatch(body, /<img/);
  assert.match(body, /&lt;img src=x onerror=alert\(1\)&gt;/);
});

// The one styling branch in the results header nothing asserted in its passing
// arm: the count line goes green only when every case passed. A partial pass is
// already pinned as `critical`; without this the class could be hard-wired to
// `critical` and a clean run would still read as a failure.
test("an all-pass run styles its count line as good, not critical", () => {
  const allPass = resultsMarkup({
    passed: 2,
    total: 2,
    cases: [
      { label: "a", pass: true, timeMs: 1 },
      { label: "b", pass: true, timeMs: 1 },
    ],
  });
  assert.match(allPass.body, /class="good small"/);
  assert.doesNotMatch(allPass.body, /class="critical small"/);

  // And the boundary is "every one", not "most": one failure out of many is
  // still critical.
  const nearly = resultsMarkup({
    passed: 1,
    total: 2,
    cases: [
      { label: "a", pass: true, timeMs: 1 },
      {
        label: "b",
        pass: false,
        expected: "1",
        got: "2",
        error: "",
        timeMs: 1,
      },
    ],
  });
  assert.match(nearly.body, /class="critical small"/);
  // A run with no cases at all passes vacuously and must not read as a failure.
  assert.match(
    resultsMarkup({ passed: 0, total: 0, cases: [] }).body,
    /class="good small"/,
  );
});

// The second half of the stale-republish guard, which no fixture separated from
// the first. The only test for it sends a lower `at` AND a false `final`, so
// both disjuncts are true at once and dropping either leaves it passing. The
// case this isolates is the one the code comment was written for: two updates
// landing in the same millisecond, where `at` cannot break the tie and only
// "this turn is already closed" can.
test("a closed turn is not reopened by an interim update at the same instant", () => {
  const panel = newPanel();
  const view = createTranscriptView(stubDocument, panel);

  view.upsert(
    "t1",
    "interviewer",
    "Walk me through your approach.",
    true,
    5_000,
  );
  assert.equal(rowText(panel, 0), "Walk me through your approach.");

  // Same clock reading, final going true -> false. `at < row.at` is false here,
  // so the `row.final && !final` clause is the only thing refusing it.
  view.upsert("t1", "interviewer", "Walk me", false, 5_000);
  assert.equal(
    rowText(panel, 0),
    "Walk me through your approach.",
    "a closed turn does not reopen, and does not shorten",
  );

  // A later interim is refused for the same reason, not because of the clock.
  view.upsert("t1", "interviewer", "Walk", false, 9_000);
  assert.equal(rowText(panel, 0), "Walk me through your approach.");

  // A later *final* correction is still accepted: the guard is about reopening
  // a closed turn, not about freezing it.
  view.upsert(
    "t1",
    "interviewer",
    "Walk me through your approach, please.",
    true,
    9_000,
  );
  assert.equal(rowText(panel, 0), "Walk me through your approach, please.");
});

// The class the stylesheet draws each row from, which no test read even though
// the stub has carried the field all along. It is the only thing that tells the
// two speakers apart visually, so with it hard-wired the transcript renders as
// one voice and the reader cannot see who said what.
test("each transcript row is classed by who is speaking", () => {
  const panel = newPanel();
  const view = createTranscriptView(stubDocument, panel);

  view.upsert("q1", "interviewer", "Why a hash map?", true, 1_000);
  view.upsert("a1", "you", "Constant lookup.", true, 2_000);

  assert.equal(panel.children[0].className, "transcript-row alex");
  assert.equal(panel.children[1].className, "transcript-row you");
  // The label and the class have to agree: they are read by different people
  // -- one by a screen reader, one by the stylesheet -- and a row that says
  // "Jim" while styled as the candidate misattributes the sentence.
  assert.equal(rowLabel(panel, 0), "Jim");
  assert.equal(rowLabel(panel, 1), "You");

  // Any speaker that is not the interviewer is the candidate: the class is a
  // two-way split, not an enumeration that a third value could fall out of.
  view.upsert("a2", "candidate", "And O(n) space.", true, 3_000);
  assert.equal(panel.children[2].className, "transcript-row you");
  assert.equal(rowLabel(panel, 2), "You");
});

test("a whiteboard report shows the board where the code block would be", () => {
  const session = {
    report: {
      codingScore: 70,
      communicationScore: 70,
      decision: "NO_HIRE",
      summary: "Solid trace.",
      hintsUsed: 0,
      codingFeedback: { strengths: [], improvements: [] },
      communicationFeedback: { strengths: [], improvements: [] },
    },
    problemTitle: "Two Sum",
    language: "python",
    code: "",
    transcript: [],
    at: "2026-08-17",
  };
  const image = "data:image/jpeg;base64,/9j/4AAQSkZJRg==";

  // Without a board this is the editor interview it has always been, and the
  // empty editor says so rather than claiming a board nobody drew on.
  const editor = reportMarkup(session);
  assert.match(editor, /Your final code \(Python\)/);
  assert.match(editor, /\(editor was empty\)/);
  assert.doesNotMatch(editor, /final board/);

  const board = reportMarkup({ ...session, board: image });
  assert.match(board, /Your final board/);
  assert.match(board, new RegExp(`src="${image.replace(/[/+]/g, "\\$&")}"`));
  assert.doesNotMatch(board, /Your final code/);
  assert.doesNotMatch(board, /\(editor was empty\)/);

  // The one `src` this card emits, so what may go in it is a shape rather than
  // whatever the caller had. A page that handed it a URL of its own, or a
  // canvas that would not export, gets a sentence instead of an image.
  for (const refused of [
    "https://example.test/board.jpg",
    "javascript:alert(1)",
    "data:text/html;base64,PHA+",
    "",
    null,
    7,
  ]) {
    const bad = reportMarkup({ ...session, board: refused });
    assert.match(
      bad,
      /The board could not be read back\./,
      `${String(refused)} was rendered`,
    );
    assert.doesNotMatch(bad, /<img/);
  }

  // The export says where the board is rather than carrying a hundred
  // kilobytes of base64 that no markdown reader will render.
  const markdown = reportMarkdown({ ...session, board: image });
  assert.match(markdown, /## Your board, step by step/);
  assert.match(markdown, /The board images are not part of this file\./);
  assert.match(markdown, /If this interview was recorded/);
  assert.doesNotMatch(markdown, /## Final code/);
  assert.doesNotMatch(markdown, /base64/);
  assert.match(reportMarkdown(session), /## Final code \(Python\)/);
});

test("a silent session renders communication as not assessed", () => {
  const report = sanitizeReport({
    codingScore: 85,
    communicationScore: null,
    decision: "NO_HIRE",
    summary: "Coding was assessed; communication was not assessed.",
    hintsUsed: 0,
    codingFeedback: { strengths: ["Correct solution"], improvements: [] },
    communicationFeedback: {
      strengths: [],
      improvements: [],
    },
  });
  const session = {
    report,
    problemTitle: "Chargeback Pair Match",
    language: "python",
    code: "return [0, 1]",
  };

  const card = reportMarkup(session);
  assert.match(card, /<p>Communication<\/p><strong>Not assessed<\/strong>/);
  assert.doesNotMatch(card, />null<span> \/ 100/);

  const markdown = reportMarkdown(session);
  assert.match(markdown, /\| Communication \| Not assessed \|/);
  assert.doesNotMatch(markdown, /Communication \| null \/ 100/);
});

test("a whiteboard report walks the board step by step under the names the candidate saw", () => {
  const image = "data:image/jpeg;base64,/9j/4AAQSkZJRg==";
  const later = "data:image/jpeg;base64,/9j/4BBQSkZJRg==";
  const report = sanitizeReport({
    codingScore: 70,
    communicationScore: 65,
    decision: "HIRE",
    summary: "Solid trace.",
    hintsUsed: 0,
    codingFeedback: { strengths: ["Drew the map"], improvements: [] },
    communicationFeedback: { strengths: [], improvements: [] },
    interviewMode: "whiteboard",
    frameworkAssessment: {
      rubricVersion: 1,
      phases: frameworkPhases.map((phase) => ({
        phase,
        score: phase === "Coding" ? 55 : 80,
        weaknessTags: [],
      })),
    },
    frameworkEvidence: [
      {
        atMs: 65_000,
        phase: "coding",
        source: "board_snapshot",
        kind: "observed",
        confidence: 90,
        summary: "Walked the second example across the table.",
        frameworkVersion: 1,
      },
      {
        atMs: 70_000,
        phase: "optimizations",
        source: "session_timing",
        kind: "skipped",
        confidence: 100,
        summary: "Moved on before stating the complexity.",
        frameworkVersion: 1,
      },
    ],
  });
  const card = reportMarkup({
    report,
    problemTitle: "Two Sum",
    language: "python",
    code: "",
    board: later,
    boardPhases: [
      ["example", image],
      ["coding", later],
      // Not a shape the card may put in a `src`, so the step shows without it.
      ["algorithm", "https://example.test/board.jpg"],
    ],
  });

  // The steps carry the whiteboard's names, and the coding score is for the
  // board work rather than for code nobody wrote.
  assert.match(card, /Your board, step by step/);
  assert.match(card, /<p>Board work<\/p>/);
  assert.doesNotMatch(card, /<p>Coding<\/p>/);
  for (const name of [
    "Repeat",
    "Example",
    "Approach",
    "Trace",
    "Edge cases",
    "Complexity",
  ]) {
    assert.match(card, new RegExp(`\\d\\. ${name}</strong>`));
  }
  assert.match(card, /4\. Trace<\/strong><span>55 \/ 100<\/span>/);
  // A board step scored with nothing recorded for it says so, as the table
  // does at an editor; Trace has its evidence and says nothing more.
  assert.match(
    card,
    /3\. Approach<\/strong><span>80 \/ 100 <span class="muted small">no evidence recorded<\/span><\/span>/,
  );
  assert.match(card, /Walked the second example across the table\./);
  // A step the interviewer closed as skipped says so, rather than reading as
  // a step where nothing was recorded at all.
  assert.match(
    card,
    /6\. Complexity<\/strong>.*?Skipped: Moved on before stating the complexity\./,
  );
  // Two step images and the final board, and nothing from the refused one.
  // `?? []`: with no image at all `match` is null, and `.length` of it is a
  // TypeError that hides which assertion this was.
  assert.equal((card.match(/<img /g) ?? []).length, 3);
  assert.doesNotMatch(card, /example\.test/);
  assert.match(card, /Your final board/);
  // The coding table moved into the timeline, and the code block is gone.
  assert.doesNotMatch(card, /<caption>REACTO<\/caption>/);
  assert.doesNotMatch(card, /Your final code/);

  // Opened from history there are no pictures, and the card says where they
  // are rather than showing an empty editor.
  const saved = reportMarkup({
    report,
    problemTitle: "Two Sum",
    language: "not recorded",
    code: "(final code was not saved)",
  });
  assert.match(saved, /Board images are not saved with the report\./);
  assert.match(saved, /If this interview was recorded/);
  assert.match(saved, /No checkpoint was recorded for this step\./);
  assert.doesNotMatch(saved, /<img/);

  const markdown = reportMarkdown({
    report,
    problemTitle: "Two Sum",
    language: "python",
    code: null,
    transcript: null,
    at: "2026-10-01",
  });
  assert.match(markdown, /\| Board work \| 70 \/ 100 \|/);
  assert.match(markdown, /\| Trace \| 55 \/ 100 \|/);
  assert.match(markdown, /4\. \*\*Trace\*\*\n {3}- Walked the second example/);
  assert.match(
    markdown,
    /6\. \*\*Complexity\*\*\n {3}- Skipped: Moved on before stating/,
  );
  assert.doesNotMatch(markdown, /## Final code/);
});

test("report and replay cards and Markdown retain the resolved interviewer style", () => {
  for (const incomplete of [false, true]) {
    const report = sanitizeReport({
      incomplete,
      interviewerVoice: "Charon",
      interviewerAccent: "British",
    });
    const options = {
      report,
      problemTitle: "Exercise",
      language: "python",
      code: "",
      transcript: [],
      at: "2026-10-09",
    };
    assert.match(
      reportMarkup(options),
      /Voice: Charon; English accent: British/,
    );
    assert.match(
      reportMarkdown(options),
      /Voice: Charon; English accent: British/,
    );
    const legacy = { ...options, report: sanitizeReport({ incomplete }) };
    assert.doesNotMatch(reportMarkup(legacy), /Voice:|English accent:/);
    assert.doesNotMatch(reportMarkdown(legacy), /Voice:|English accent:/);
  }
  for (const [style, expected, absent] of [
    [{ interviewerVoice: "Orus" }, /Voice: Orus/, /English accent:/],
    [
      { interviewerAccent: "Australian" },
      /English accent: Australian/,
      /Voice:/,
    ],
  ]) {
    const report = sanitizeReport(style);
    const card = reportMarkup({ report, problemTitle: "Exercise", code: "" });
    assert.match(card, expected);
    assert.doesNotMatch(card, absent);
  }
  const untrusted = sanitizeReport({
    interviewerVoice: "<img src=x onerror=alert(1)>",
    interviewerAccent: "British",
  });
  const card = reportMarkup({
    report: untrusted,
    problemTitle: "Exercise",
    code: "",
  });
  assert.doesNotMatch(card, /<img src=x/);
  assert.match(card, /&lt;img src=x/);
});

test("markdown export includes test run history", () => {
  const markdown = reportMarkdown({
    report: {
      codingScore: 70,
      communicationScore: 70,
      decision: "NO HIRE",
      summary: "Needs more practice.",
      codingFeedback: {
        strengths: [],
        improvements: [],
      },
      communicationFeedback: {
        strengths: [],
        improvements: [],
      },
    },
    problemTitle: "Two Sum",
    language: "python",
    code: "def solve(nums):\n    return sum(nums)",
    transcript: [],
    at: "2026-10-13",
    testHistory: [
      {
        runNumber: 1,
        timestamp: "2026-10-13T10:00:00.000Z",
        language: "python",
        code: "def solve(nums):\n    return sum(nums)",
        passed: 0,
        total: 3,
        setupError: null,
        cases: [
          {
            label: "Case 1",
            input: "[1, 2, 3]",
            expected: "6",
            got: "6",
            pass: true,
            error: null,
          },
          {
            label: "Case 2",
            input: "[2, 4]",
            expected: "6",
            got: "8",
            pass: false,
            error: null,
          },
        ],
      },
    ],
  });

  assert.match(markdown, /## Test Run History/);
  assert.match(markdown, /### Run 1/);
  assert.match(markdown, /Code snapshot/);
  assert.match(markdown, /Case 2/);
  assert.match(markdown, /Expected: 6/);
  assert.match(markdown, /Actual: 8/);
});
test("markdown lists unclear lines and tags them in the transcript", () => {
  const markdown = reportMarkdown({
    report: sanitizeReport({ decision: "HIRE" }),
    problemTitle: "Two Sum",
    language: "python",
    code: "",
    transcript: [
      {
        id: "jim-1",
        speaker: "interviewer",
        text: "Use a hash map.",
        final: true,
      },
      {
        id: "you-1",
        speaker: "you",
        text: "Sorry, could you repeat that?",
        final: true,
      },
      {
        id: "jim-2",
        speaker: "interviewer",
        text: "Try sorting.",
        final: true,
      },
    ],
    at: "2026-01-02",
    unclearLines: ["Use a hash map."],
    unclearIds: ["jim-1"],
  });

  assert.match(
    markdown,
    /## Lines you marked as unclear\n\n1\. Jim: "Use a hash map\."/,
  );
  assert.match(markdown, /\*\*Jim \(marked unclear\):\*\* Use a hash map\./);
  assert.match(markdown, /\*\*Jim:\*\* Try sorting\./);
});

test("a report without unclear lines has no unclear section", () => {
  const session = {
    report: sanitizeReport({ decision: "HIRE" }),
    problemTitle: "Two Sum",
    language: "python",
    code: "",
    transcript: [],
    at: "2026-01-02",
  };
  assert.doesNotMatch(reportMarkdown(session), /marked as unclear/);
  assert.doesNotMatch(reportMarkup(session), /marked as unclear/);
});
test("markdown tags only the marked turn when Jim repeats himself", () => {
  const markdown = reportMarkdown({
    report: sanitizeReport({ decision: "HIRE" }),
    problemTitle: "Two Sum",
    language: "python",
    code: "",
    transcript: [
      {
        id: "jim-1",
        speaker: "interviewer",
        text: "Try sorting.",
        final: true,
      },
      { id: "you-1", speaker: "you", text: "Sorry?", final: true },
      {
        id: "jim-2",
        speaker: "interviewer",
        text: "Try sorting.",
        final: true,
      },
    ],
    at: "2026-01-02",
    unclearLines: ["Try sorting."],
    unclearIds: ["jim-2"],
  });

  assert.match(markdown, /1\. Jim: "Try sorting\."/);
  assert.equal(markdown.match(/Jim \(marked unclear\)/g)?.length, 1);
  assert.match(
    markdown,
    /\*\*Jim:\*\* Try sorting\.\n\n\*\*You:\*\* Sorry\?\n\n\*\*Jim \(marked unclear\):\*\* Try sorting\./,
  );
});

test("report renders same-category progress, deltas, and side-by-side phase feedback", () => {
  const report = {
    codingScore: 82,
    communicationScore: 78,
    decision: "HIRE",
    summary: "Transferred recurrence cleanly.",
    codingFeedback: { strengths: ["Clear DP state"], improvements: [] },
    communicationFeedback: { strengths: [], improvements: [] },
    hintsUsed: 0,
  };
  const categoryComparison = {
    category: "1D DP",
    sameProblem: false,
    previous: {
      id: "prev-1",
      at: new Date(2026, 0, 2, 7, 30).getTime(),
      problemId: "step-ways",
      problemTitle: "Step Ways",
      decision: "NO_HIRE",
      codingScore: 60,
      communicationScore: 85,
      hintsUsed: 2,
    },
    current: {
      id: "curr-1",
      at: new Date(2026, 0, 9, 12, 0).getTime(),
      problemId: "vault-sweep",
      problemTitle: "Vault Sweep",
      decision: "HIRE",
      codingScore: 82,
      communicationScore: 78,
      hintsUsed: 0,
    },
    codingScoreDelta: 22,
    communicationScoreDelta: -7,
    hintsUsedDelta: -2,
    rubricComparable: true,
    prevRubricVersion: 1,
    currRubricVersion: 1,
    phaseDeltas: [
      { phase: "Repeat", previousScore: 70, currentScore: 70, delta: 0 },
      { phase: "Algorithm", previousScore: 55, currentScore: 80, delta: 25 },
      { phase: "Test", previousScore: 60, currentScore: 50, delta: -10 },
    ],
    phaseComparisons: [
      {
        phase: "Algorithm",
        previousItems: [
          {
            phase: "Algorithm",
            weakness: "Jumped to code before recurrence",
            drill: "Write the state transition first",
          },
        ],
        currentItems: [
          {
            phase: "Algorithm",
            weakness: "Omitted space complexity of rolling variables",
            drill: "Compare table vs rolling space",
          },
        ],
        status: "still_flagged",
      },
      {
        phase: "Test",
        previousItems: [
          {
            phase: "Test",
            weakness: "Missed n = 1 boundary case",
            drill: "Trace smallest input before running",
          },
        ],
        currentItems: [],
        status: "no_longer_flagged",
      },
    ],
  };
  const session = {
    report,
    problemTitle: "Vault Sweep",
    language: "python",
    code: "pass",
    transcript: [],
    at: "2026-01-09",
    categoryComparison,
  };

  const html = reportMarkup(session);
  assert.match(html, /<h3>Category progress · 1D DP<\/h3>/);
  assert.match(
    html,
    /Compared with Step Ways · 2026-01-02 · NO HIRE \(previous problem in this category\)/,
  );
  assert.match(html, /<strong>Coding:<\/strong> 60 -> 82 \(\+22\)/);
  assert.match(html, /<strong>Communication:<\/strong> 85 -> 78 \(-7\)/);
  assert.match(html, /<strong>Hints used:<\/strong> 2 -> 0 \(-2\)/);
  assert.match(
    html,
    /<th scope="row">Algorithm<\/th><td>55<\/td><td>80<\/td><td>\+25<\/td>/,
  );
  assert.match(
    html,
    /<th scope="row">Test<\/th><td>60<\/td><td>50<\/td><td>-10<\/td>/,
  );
  assert.match(html, /Flagged in both attempts/);
  assert.match(html, /No improvement item flagged in this phase/);
  assert.match(html, /Jumped to code before recurrence/);
  assert.match(html, /Omitted space complexity of rolling variables/);

  const whiteboardHtml = reportMarkup({
    ...session,
    report: { ...report, interviewMode: "whiteboard" },
  });
  assert.match(
    whiteboardHtml,
    /<strong>Board work:<\/strong> 60 -> 82 \(\+22\)/,
  );
  assert.match(
    whiteboardHtml,
    /<th scope="row">Approach<\/th><td>55<\/td><td>80<\/td><td>\+25<\/td>/,
  );
  assert.match(
    whiteboardHtml,
    /<th scope="row">Edge cases<\/th><td>60<\/td><td>50<\/td><td>-10<\/td>/,
  );

  const markdown = reportMarkdown(session);
  assert.match(markdown, /^## Category progress · 1D DP$/m);
  assert.match(
    markdown,
    /Compared with Step Ways · 2026-01-02 · NO HIRE \(previous problem in this category\)/,
  );
  assert.match(markdown, /- \*\*Coding:\*\* 60 -> 82 \(\+22\)/);
  assert.match(markdown, /\| Algorithm \| 55 \| 80 \| \+25 \|/);
  assert.match(markdown, /- \*\*Algorithm\*\* \(Flagged in both attempts\)/);
  assert.match(
    markdown,
    /- \*\*Test\*\* \(No improvement item flagged in this phase\)/,
  );

  const missingMetrics = {
    ...session,
    categoryComparison: {
      ...categoryComparison,
      previous: {
        ...categoryComparison.previous,
        codingScore: null,
        communicationScore: undefined,
        hintsUsed: null,
      },
      codingScoreDelta: null,
      communicationScoreDelta: null,
      hintsUsedDelta: null,
    },
  };
  assert.match(
    reportMarkup(missingMetrics),
    /<strong>Coding:<\/strong> n\/a -> 82 \(n\/a\)/,
  );
  assert.match(
    reportMarkdown(missingMetrics),
    /- \*\*Coding:\*\* n\/a -> 82 \(n\/a\)/,
  );

  const missingCurrentMetrics = {
    ...session,
    report: { ...report, codingScore: 0, communicationScore: 0, hintsUsed: 0 },
    categoryComparison: {
      ...categoryComparison,
      current: {
        ...categoryComparison.current,
        codingScore: null,
        communicationScore: null,
        hintsUsed: null,
      },
      codingScoreDelta: null,
      communicationScoreDelta: null,
      hintsUsedDelta: null,
    },
  };
  assert.match(
    reportMarkup(missingCurrentMetrics),
    /<strong>Coding:<\/strong> 60 -> n\/a \(n\/a\)/,
  );
  assert.match(
    reportMarkdown(missingCurrentMetrics),
    /- \*\*Coding:\*\* 60 -> n\/a \(n\/a\)/,
  );
});

// A session set beside an earlier one of its category. `previous` and the rest
// name what a test changes in the comparison.
function comparedSession({ report, code = "pass", previous, ...comparison }) {
  return {
    report,
    problemTitle: "Vault Sweep",
    language: "python",
    code,
    transcript: [],
    at: "2026-01-09",
    categoryComparison: {
      category: "1D DP",
      sameProblem: false,
      previous: {
        at: "2026-01-02",
        problemTitle: "Step Ways",
        decision: "HIRE",
        codingScore: 70,
        communicationScore: 75,
        hintsUsed: 1,
        ...previous,
      },
      codingScoreDelta: 10,
      communicationScoreDelta: 5,
      hintsUsedDelta: -1,
      rubricComparable: true,
      prevRubricVersion: 1,
      currRubricVersion: 1,
      phaseDeltas: [],
      phaseComparisons: [],
      ...comparison,
    },
  };
}

test("report renders rubric-version boundary note when rubricComparable is false", () => {
  const session = comparedSession({
    report: {
      codingScore: 80,
      communicationScore: 80,
      decision: "HIRE",
      summary: "Good.",
      codingFeedback: { strengths: [], improvements: [] },
      communicationFeedback: { strengths: [], improvements: [] },
      hintsUsed: 1,
    },
    hintsUsedDelta: 0,
    rubricComparable: false,
    currRubricVersion: 2,
  });

  const html = reportMarkup(session);
  const markdown = reportMarkdown(session);
  for (const output of [html, markdown]) {
    assert.match(
      output,
      /Step score changes omitted: previous attempt used rubric v1, current uses v2\./,
    );
  }
  assert.doesNotMatch(html, /category-phase-scores/);

  const unversioned = {
    ...session,
    categoryComparison: {
      ...session.categoryComparison,
      prevRubricVersion: null,
      currRubricVersion: null,
    },
  };
  assert.doesNotMatch(
    reportMarkup(unversioned),
    /Step score changes omitted|rubric unversioned/,
  );
  assert.doesNotMatch(
    reportMarkdown(unversioned),
    /Step score changes omitted|rubric unversioned/,
  );
});

test("incomplete reports never render category progress even when categoryComparison is passed", () => {
  const session = comparedSession({
    report: {
      incomplete: true,
      summary: "Ended early.",
      hintsUsed: 0,
    },
    code: "",
    phaseDeltas: [
      { phase: "Algorithm", previousScore: 55, currentScore: 80, delta: 25 },
    ],
  });

  assert.doesNotMatch(reportMarkup(session), /Category progress|Step Ways/);
  assert.doesNotMatch(reportMarkdown(session), /Category progress|Step Ways/);
});

test("category comparison escapes untrusted strings in HTML and Markdown", () => {
  const session = comparedSession({
    report: {
      codingScore: 80,
      communicationScore: 80,
      decision: "HIRE",
      summary: "Done.",
      codingFeedback: { strengths: [], improvements: [] },
      communicationFeedback: { strengths: [], improvements: [] },
      hintsUsed: 0,
    },
    category: "<script>cat</script>",
    previous: {
      at: "<script>date</script>",
      problemTitle: "<script>title</script>",
      decision: "NO_HIRE",
      codingScore: 60,
      communicationScore: 70,
    },
    codingScoreDelta: 20,
    communicationScoreDelta: 10,
    phaseComparisons: [
      {
        phase: "Algorithm",
        previousItems: [
          {
            phase: "Algorithm",
            weakness: "<script>prev-weakness</script>",
            drill: "<script>prev-drill</script>",
          },
        ],
        currentItems: [
          {
            phase: "Algorithm",
            weakness: "<script>curr-weakness</script>",
            drill: "<script>curr-drill</script>",
          },
        ],
        status: "still_flagged",
      },
    ],
  });

  const html = reportMarkup(session);
  assert.doesNotMatch(html, /<script>/);
  for (const tag of [
    "cat",
    "date",
    "title",
    "prev-weakness",
    "prev-drill",
    "curr-weakness",
    "curr-drill",
  ]) {
    assert.match(html, new RegExp(`&lt;script&gt;${tag}&lt;/script&gt;`));
  }

  const markdown = reportMarkdown(session);
  for (const tag of [
    "cat",
    "date",
    "title",
    "prev-weakness",
    "prev-drill",
    "curr-weakness",
    "curr-drill",
  ]) {
    assert.match(markdown, new RegExp(`\\\\<script>${tag}\\\\</script>`));
  }
});

test("stage directions match the list the agent's monitor reads", () => {
  // The same file holds the Rust monitor in src/agent/turn_monitor.rs to the
  // same two patterns, so the live view and the log agree on what a leak is.
  const leaks = JSON.parse(
    readFileSync(
      new URL("../fixtures/stage-direction-leaks.json", import.meta.url),
      "utf8",
    ),
  );
  for (const text of leaks.leak)
    assert.equal(isStageDirectionLeak(text), true, text);
  for (const text of leaks.clean)
    assert.equal(isStageDirectionLeak(text), false, text);
});

test("a scored phase the interview recorded no evidence for says so", () => {
  const evidence = (phase, kind) => ({
    atMs: 1000,
    phase,
    source: "candidate_speech",
    kind,
    confidence: 90,
    summary: "A row",
    frameworkVersion: 1,
  });
  const report = {
    codingScore: 70,
    communicationScore: 70,
    decision: "HIRE",
    summary: "Grounded",
    codingFeedback: { strengths: [], improvements: [] },
    communicationFeedback: { strengths: [], improvements: [] },
    hintsUsed: 0,
    rounds: [{ kind: "coding", budgetMin: 37, status: "complete" }],
    frameworkAssessment: {
      rubricVersion: 1,
      phases: [
        { phase: "Repeat", score: 90 },
        { phase: "Example", score: 80 },
        { phase: "Algorithm", score: 70 },
        { phase: "Coding", score: 60 },
        { phase: "Test", score: null },
        { phase: "Optimizations", score: 50 },
        ...["Situation", "Task", "Action", "Result"].map((phase) => ({
          phase,
          score: null,
        })),
      ],
    },
    // Repeat and Coding have evidence; Example's only row is a skip, which is
    // no evidence; Algorithm and Optimizations have none; Test is unscored.
    frameworkEvidence: [
      evidence("repeat", "observed"),
      evidence("coding", "inferred"),
      evidence("example", "skipped"),
    ],
  };
  const session = {
    report,
    problemTitle: "Two Sum",
    language: "python",
    code: "pass",
    transcript: [],
    at: "now",
  };
  const html = reportMarkup(session);
  const row = (label) =>
    html.match(new RegExp(`<th scope="row">${label}</th><td>(.*?)</td>`))[1];
  for (const label of ["Repeat", "Coding"]) {
    assert.doesNotMatch(row(label), /no evidence recorded/, label);
  }
  for (const label of ["Example", "Algorithm", "Optimizations"]) {
    assert.match(row(label), /no evidence recorded/, label);
  }
  assert.doesNotMatch(row("Test"), /no evidence recorded/, "unscored");
  const markdown = reportMarkdown(session);
  assert.match(
    markdown,
    /\| Algorithm \| 70 \/ 100 \(no evidence recorded\) \|/,
  );
  assert.match(markdown, /\| Repeat \| 90 \/ 100 \|/);
});
