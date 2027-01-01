import { test } from "node:test";
import assert from "node:assert/strict";
import {
  endInterviewScope,
  functionBody,
  loadInterview,
  read,
} from "./source.js";
import { CLOSING_CAPTION_ATTRIBUTE, MAX_UNCLEAR_LINES } from "../../web/lib.js";

let captionCopies = 0;

async function setupCaptions(t, { scrollable = false, subpixel = 0 } = {}) {
  // Caption state is module-level, so each case imports a fresh copy.
  const captions = await import(
    `../../web/captions.js?copy=${++captionCopies}`
  );
  const nodes = { captionsText: { textContent: "" } };
  nodes.captionsBar = scrollable
    ? layoutBar(nodes, subpixel)
    : { hidden: true };
  captions.initCaptions({ nodes });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  return { captions, nodes };
}

function finishJim(t, nodes, text) {
  const expected = `[Jim]: ${text}`;
  for (let ticks = 0; ticks < text.length; ticks++) {
    if (nodes.captionsText.textContent === expected) break;
    t.mock.timers.tick(300);
  }
  assert.equal(nodes.captionsText.textContent, expected);
}

function finishDismissal(t, nodes, text) {
  for (
    let ticks = 0;
    ticks < text.length && !nodes.captionsBar.hidden;
    ticks++
  ) {
    t.mock.timers.tick(300);
  }
  assert.equal(
    nodes.captionsBar.hidden,
    true,
    "a pending edit must dismiss Jim after the final reveal",
  );
}

// Execute page logic against test dependencies without its browser startup.
function loadInterviewFunction(name, scope) {
  const body = `${functionBody(read("web/interview.js"), name)}\n}`;
  return new Function("scope", `with (scope) { ${body}\nreturn ${name}; }`)(
    scope,
  );
}

test("a stage direction Jim reads aloud never reaches the captions", async (t) => {
  const { captions, nodes } = await setupCaptions(t);
  const opening = "Sure, let us walk through the next part of the approach";
  captions.updateCaptions("interviewer", opening, "a");
  t.mock.timers.tick(300);
  assert.match(nodes.captionsText.textContent, /^\[Jim\]: /);
  assert.notEqual(
    nodes.captionsText.textContent,
    `[Jim]: ${opening}`,
    "still revealing",
  );
  // A later chunk shows the turn was a stage direction: what was on the bar
  // is withdrawn mid-reveal, and the rest of the turn is never shown, even a
  // copy without the label.
  captions.updateCaptions("interviewer", `${opening} [SYSTEM EVENT] go`, "a");
  assert.equal(nodes.captionsBar.hidden, true);
  assert.equal(nodes.captionsText.textContent, "");
  t.mock.timers.tick(3000);
  assert.equal(nodes.captionsText.textContent, "");
  captions.updateCaptions("interviewer", opening, "a", { final: true });
  t.mock.timers.tick(3000);
  assert.equal(nodes.captionsBar.hidden, true);
  // The next turn shows as usual.
  captions.updateCaptions("interviewer", "Next question.", "b", {
    final: true,
  });
  finishJim(t, nodes, "Next question.");
});

test("withdrawing Jim's line leaves the candidate's caption and its timer", async (t) => {
  const { captions, nodes } = await setupCaptions(t);
  captions.updateCaptions("you", "I will", "c");
  captions.updateCaptions("interviewer", "Sure", "j");
  captions.updateCaptions("you", "I will count", "c");
  assert.equal(nodes.captionsText.textContent, "[You]: I will count");
  captions.updateCaptions("interviewer", "Sure [SYSTEM EVENT]", "j");
  assert.equal(nodes.captionsText.textContent, "[You]: I will count");
  t.mock.timers.tick(13000);
  assert.equal(
    nodes.captionsBar.hidden,
    true,
    "the candidate's caption still idles out",
  );
});

test("the listening placeholder hides after twelve seconds", async (t) => {
  const { captions, nodes } = await setupCaptions(t);
  nodes.captionsText.textContent = "Listening...";
  captions.showCaptions();

  assert.equal(nodes.captionsBar.hidden, false);
  t.mock.timers.tick(11999);
  assert.equal(nodes.captionsBar.hidden, false);
  t.mock.timers.tick(1);
  assert.equal(nodes.captionsBar.hidden, true);
});

test("candidate captions keep their window and renew the idle timeout", async (t) => {
  const { captions, nodes } = await setupCaptions(t);
  const text =
    `${"I am checking the input constraints ".repeat(6)}` +
    "before choosing a data structure. I will use a hash map.";

  captions.updateCaptions("you", text, "you-1");
  assert.equal(nodes.captionsText.textContent, "[You]: I will use a hash map.");
  assert.equal(nodes.captionsBar.hidden, false);

  t.mock.timers.tick(11000);
  assert.equal(nodes.captionsBar.hidden, false);

  captions.updateCaptions("you", "I will scan the array once.", "you-1");
  assert.equal(
    nodes.captionsText.textContent,
    "[You]: I will scan the array once.",
  );

  // The previous update's deadline must not hide the renewed caption.
  t.mock.timers.tick(1000);
  assert.equal(nodes.captionsBar.hidden, false);
  t.mock.timers.tick(10999);
  assert.equal(nodes.captionsBar.hidden, false);
  t.mock.timers.tick(1);
  assert.equal(nodes.captionsBar.hidden, true);
});

test("interim interviewer captions pace cumulative updates", async (t) => {
  const { captions, nodes } = await setupCaptions(t);

  captions.updateCaptions("interviewer", "Use a hash map.", "jim-1");
  assert.equal(nodes.captionsText.textContent, "[Jim]: Use a ha");
  assert.equal(nodes.captionsBar.hidden, false);

  t.mock.timers.tick(300);
  assert.equal(nodes.captionsText.textContent, "[Jim]: Use a hash map.");

  captions.updateCaptions("interviewer", "Use a", "jim-1");
  assert.equal(nodes.captionsText.textContent, "[Jim]: Use a hash map.");

  captions.updateCaptions("interviewer", "Try sorting.", "jim-2");
  assert.equal(nodes.captionsText.textContent, "[Jim]: Try sort");
  t.mock.timers.tick(300);
  assert.equal(nodes.captionsText.textContent, "[Jim]: Try sorting.");
});

test("a finished interviewer turn is shown in full", async (t) => {
  const { captions, nodes } = await setupCaptions(t);
  const text =
    "Start by checking how often each value appears in the input. " +
    "Store counts in a hash map so repeated values are handled consistently. " +
    "Then scan the array once and compare each value with its required complement.";

  assert.ok(text.length > 160);

  captions.updateCaptions("interviewer", text, "jim-1");
  const beforeFinal = nodes.captionsText.textContent;
  captions.updateCaptions("interviewer", text, "jim-1", { final: true });

  assert.equal(nodes.captionsText.textContent, beforeFinal);

  t.mock.timers.tick(300);
  assert.equal(nodes.captionsText.textContent, `[Jim]: ${text.slice(0, 16)}`);

  // Past 160 characters the reveal must keep the opening, not slide a window.
  for (let ticks = 0; ticks < text.length; ticks++) {
    assert.ok(
      nodes.captionsText.textContent.startsWith(`[Jim]: ${text.slice(0, 16)}`),
      `the opening was cut: ${nodes.captionsText.textContent}`,
    );
    if (nodes.captionsText.textContent === `[Jim]: ${text}`) break;
    t.mock.timers.tick(300);
  }
  finishJim(t, nodes, text);

  // Later ticks must neither trim nor hide the retained turn.
  t.mock.timers.tick(300);
  assert.equal(nodes.captionsText.textContent, `[Jim]: ${text}`);
  t.mock.timers.tick(60000);
  assert.equal(nodes.captionsBar.hidden, false);
});

// A bar laid out the way the browser lays out #captions-bar: content one pixel
// per character, a viewport of `clientHeight`, and no scroll position while
// hidden. As in the browser, every change of scrollTop queues one scroll
// event for the next frame, whoever caused it: a write, or the clamp when the
// text gets shorter. `scrollTo` is the candidate, whose event runs at once
// unless queued.
// `subpixel` is how far past, or when negative short of, the whole-pixel
// bottom a zoomed browser lets an overflowing bar scroll, while scrollHeight
// and clientHeight stay whole.
function layoutBar(nodes, subpixel) {
  let top = 0;
  let hidden = true;
  let clientHeight = 100;
  let pending = false;
  let words = "";
  const listeners = [];
  const height = () => (hidden ? 0 : Math.max(clientHeight, words.length));
  const bottom = () =>
    height() > clientHeight ? height() - clientHeight + subpixel : 0;
  const frame = () => {
    if (!pending) return;
    pending = false;
    for (const listener of listeners) listener();
  };
  const move = (value) => {
    const before = top;
    top = hidden ? 0 : Math.min(Math.max(0, value), bottom());
    if (top !== before && !hidden && !pending) {
      pending = true;
      setTimeout(frame, 16);
    }
  };
  nodes.captionsText = {
    get textContent() {
      return words;
    },
    set textContent(value) {
      words = value;
      move(top);
    },
  };
  return {
    get clientHeight() {
      return clientHeight;
    },
    set clientHeight(value) {
      clientHeight = value;
      move(top);
    },
    get scrollHeight() {
      return height();
    },
    get scrollTop() {
      return top;
    },
    set scrollTop(value) {
      move(value);
    },
    get hidden() {
      return hidden;
    },
    set hidden(value) {
      hidden = value;
      if (hidden) {
        top = 0;
        pending = false;
      }
    },
    addEventListener(type, listener) {
      if (type === "scroll") listeners.push(listener);
    },
    // A candidate scroll's event can also wait for the next frame, as it does
    // when the scroll lands just before one of Jim's ticks.
    scrollTo(value, { queued = false } = {}) {
      move(value);
      if (!queued) frame();
    },
  };
}

function atEnd(bar) {
  return bar.scrollTop + bar.clientHeight >= bar.scrollHeight;
}

const LONG_JIM_TURN =
  "Count each value before you pair it with its complement. ".repeat(6);

test("a long interviewer reveal follows its newest words", async (t) => {
  const { captions, nodes } = await setupCaptions(t, { scrollable: true });

  captions.updateCaptions("interviewer", LONG_JIM_TURN, "jim-1", {
    final: true,
  });
  finishJim(t, nodes, LONG_JIM_TURN);

  assert.ok(nodes.captionsBar.scrollTop > 0, "the turn must overflow");
  assert.ok(atEnd(nodes.captionsBar), "the reveal must reach the end");
});

test("a candidate rereading Jim's opening is not pulled down", async (t) => {
  const { captions, nodes } = await setupCaptions(t, { scrollable: true });

  captions.updateCaptions("interviewer", LONG_JIM_TURN, "jim-1", {
    final: true,
  });
  for (let ticks = 0; ticks < 20; ticks++) t.mock.timers.tick(300);
  assert.ok(nodes.captionsBar.scrollTop > 0, "the reveal must overflow first");

  nodes.captionsBar.scrollTo(0);
  finishJim(t, nodes, LONG_JIM_TURN);
  assert.equal(nodes.captionsBar.scrollTop, 0);
});

test("a candidate scrolling back to the end resumes the follow", async (t) => {
  const { captions, nodes } = await setupCaptions(t, { scrollable: true });
  const bar = nodes.captionsBar;

  captions.updateCaptions("interviewer", LONG_JIM_TURN, "jim-1", {
    final: true,
  });
  for (let ticks = 0; ticks < 20; ticks++) t.mock.timers.tick(300);
  bar.scrollTo(0);
  t.mock.timers.tick(300);
  bar.scrollTo(bar.scrollHeight);

  finishJim(t, nodes, LONG_JIM_TURN);
  assert.ok(atEnd(bar), "the reveal must follow again from the end");
});

test("scrolling up and back down between ticks resumes the follow", async (t) => {
  const { captions, nodes } = await setupCaptions(t, { scrollable: true });
  const bar = nodes.captionsBar;
  const opening = LONG_JIM_TURN.slice(0, 200);

  // Caught up and waiting for more, so no tick runs between the two scrolls.
  captions.updateCaptions("interviewer", opening, "jim-1");
  finishJim(t, nodes, opening);
  t.mock.timers.tick(16);
  const bottom = bar.scrollTop;
  bar.scrollTo(0);
  bar.scrollTo(bar.scrollHeight);
  assert.equal(bar.scrollTop, bottom, "back exactly where the tick left it");

  captions.updateCaptions("interviewer", LONG_JIM_TURN, "jim-1", {
    final: true,
  });
  finishJim(t, nodes, LONG_JIM_TURN);
  assert.ok(atEnd(bar), "the growth after scrolling back must be followed");
});

test("a taller bar does not restart a follow the candidate stopped", async (t) => {
  const { captions, nodes } = await setupCaptions(t, { scrollable: true });
  const bar = nodes.captionsBar;
  const opening = LONG_JIM_TURN.slice(0, 200);

  captions.updateCaptions("interviewer", opening, "jim-1");
  finishJim(t, nodes, opening);
  t.mock.timers.tick(16);
  bar.scrollTo(bar.scrollTop - 10);

  // A resize, or the compact card's cap lifting, clamps the bar to its new
  // bottom without the candidate scrolling.
  bar.clientHeight = 130;
  t.mock.timers.tick(16);
  assert.ok(atEnd(bar), "the clamp must land the bar on its new bottom");
  const clamped = bar.scrollTop;

  captions.updateCaptions("interviewer", LONG_JIM_TURN, "jim-1", {
    final: true,
  });
  finishJim(t, nodes, LONG_JIM_TURN);
  assert.equal(bar.scrollTop, clamped, "the reveal must not pull them down");
});

test("a taller zoomed bar does not restart a follow the candidate stopped", async (t) => {
  const { captions, nodes } = await setupCaptions(t, {
    scrollable: true,
    subpixel: 0.375,
  });
  const bar = nodes.captionsBar;
  const opening = LONG_JIM_TURN.slice(0, 200);

  captions.updateCaptions("interviewer", opening, "jim-1");
  finishJim(t, nodes, opening);
  t.mock.timers.tick(16);
  bar.scrollTo(bar.scrollTop - 10);

  bar.clientHeight = 130;
  t.mock.timers.tick(16);
  const clamped = bar.scrollTop;
  assert.notEqual(clamped, Math.trunc(clamped), "the clamp must be fractional");

  captions.updateCaptions("interviewer", LONG_JIM_TURN, "jim-1", {
    final: true,
  });
  finishJim(t, nodes, LONG_JIM_TURN);
  assert.equal(bar.scrollTop, clamped, "the reveal must not pull them down");
});

test("a zoomed bar that stops short of its end still resumes the follow", async (t) => {
  const { captions, nodes } = await setupCaptions(t, {
    scrollable: true,
    subpixel: -0.375,
  });
  const bar = nodes.captionsBar;
  const opening = LONG_JIM_TURN.slice(0, 200);
  const short = () => bar.scrollHeight - bar.clientHeight - bar.scrollTop;

  captions.updateCaptions("interviewer", opening, "jim-1");
  finishJim(t, nodes, opening);
  t.mock.timers.tick(16);
  bar.scrollTo(0);
  bar.scrollTo(bar.scrollHeight);
  assert.ok(short() > 0, "the bar must stop short of its whole-pixel end");

  captions.updateCaptions("interviewer", LONG_JIM_TURN, "jim-1", {
    final: true,
  });
  finishJim(t, nodes, LONG_JIM_TURN);
  assert.ok(short() < 1, "the growth after scrolling back must be followed");
});

test("a scroll of the last turn still queued does not stop the next one", async (t) => {
  const { captions, nodes } = await setupCaptions(t, { scrollable: true });
  const bar = nodes.captionsBar;
  const next = "Then scan the array and check the boundary cases. ".repeat(6);

  captions.updateCaptions("interviewer", LONG_JIM_TURN, "jim-1", {
    final: true,
  });
  finishJim(t, nodes, LONG_JIM_TURN);
  t.mock.timers.tick(16);
  // The next turn arrives before the frame that would dispatch this scroll.
  bar.scrollTo(bar.scrollTop / 2, { queued: true });

  captions.updateCaptions("interviewer", next, "jim-2", { final: true });
  finishJim(t, nodes, next);
  assert.ok(atEnd(bar), "the next turn must follow from its first tick");
});

test("a caption bar that shrinks mid reveal keeps following", async (t) => {
  const { captions, nodes } = await setupCaptions(t, { scrollable: true });
  const bar = nodes.captionsBar;

  captions.updateCaptions("interviewer", LONG_JIM_TURN, "jim-1", {
    final: true,
  });
  for (let ticks = 0; ticks < 20; ticks++) t.mock.timers.tick(300);
  assert.ok(bar.scrollTop > 0, "the reveal must overflow first");

  // The ending wait cuts the bar to 4.5rem without the candidate scrolling,
  // before the event the last follow queued has run.
  bar.clientHeight = 30;
  assert.ok(!atEnd(bar), "the shrink must leave the bar short of its end");
  t.mock.timers.tick(16);

  finishJim(t, nodes, LONG_JIM_TURN);
  assert.ok(atEnd(bar), "the newest words must stay in view");
});

test("a live turn that grows after its bar idled out still follows", async (t) => {
  const { captions, nodes } = await setupCaptions(t, { scrollable: true });
  const bar = nodes.captionsBar;
  const opening = LONG_JIM_TURN.slice(0, 200);

  captions.updateCaptions("interviewer", opening, "jim-1");
  finishJim(t, nodes, opening);
  t.mock.timers.tick(12000);
  assert.equal(bar.hidden, true, "a live turn must idle out");

  // The tick that reopens the bar already reveals past what it can hold.
  captions.updateCaptions("interviewer", LONG_JIM_TURN, "jim-1", {
    final: true,
  });
  assert.equal(bar.hidden, false);
  assert.ok(atEnd(bar), "the tick that reopens the bar must follow");
  finishJim(t, nodes, LONG_JIM_TURN);
  assert.ok(atEnd(bar), "the reveal must follow once the bar is shown");
});

test("a candidate who stopped the follow keeps it stopped past an idle bar", async (t) => {
  const { captions, nodes } = await setupCaptions(t, { scrollable: true });
  const bar = nodes.captionsBar;
  const opening = LONG_JIM_TURN.slice(0, 200);

  captions.updateCaptions("interviewer", opening, "jim-1");
  finishJim(t, nodes, opening);
  bar.scrollTo(0);
  t.mock.timers.tick(12000);
  assert.equal(bar.hidden, true, "a live turn must idle out");

  // Hiding drops the position, which the candidate did not move.
  captions.updateCaptions("interviewer", LONG_JIM_TURN, "jim-1", {
    final: true,
  });
  finishJim(t, nodes, LONG_JIM_TURN);
  assert.equal(bar.scrollTop, 0, "the reopened turn must not follow");
});

test("a new Jim turn follows after the last one was left mid scroll", async (t) => {
  const { captions, nodes } = await setupCaptions(t, { scrollable: true });
  const bar = nodes.captionsBar;
  const next = "Then scan the array and check the boundary cases. ".repeat(6);

  captions.updateCaptions("interviewer", LONG_JIM_TURN, "jim-1", {
    final: true,
  });
  finishJim(t, nodes, LONG_JIM_TURN);
  bar.scrollTo(bar.scrollTop / 2);

  captions.updateCaptions("interviewer", next, "jim-2", { final: true });
  finishJim(t, nodes, next);
  assert.ok(atEnd(bar), "the next turn must follow its own reveal");
});

test("a candidate caption does not restart a follow the candidate stopped", async (t) => {
  const { captions, nodes } = await setupCaptions(t, { scrollable: true });
  const bar = nodes.captionsBar;

  // The candidate is speaking when Jim's live turn starts, so a longer copy of
  // their segment pauses Jim instead of retiring him.
  captions.updateCaptions("you", "I will", "you-1");
  captions.updateCaptions("interviewer", LONG_JIM_TURN, "jim-1");
  for (let ticks = 0; ticks < 30; ticks++) t.mock.timers.tick(300);
  bar.scrollTo(bar.scrollTop / 2);
  assert.ok(bar.scrollTop > 0, "the candidate must stop midway");

  // Their short caption clamps the bar to its top, which is also its end.
  captions.updateCaptions("you", "I will count each value first.", "you-1");
  t.mock.timers.tick(16);

  captions.updateCaptions("interviewer", LONG_JIM_TURN, "jim-1");
  t.mock.timers.tick(300);
  assert.ok(!atEnd(bar), "the resumed reveal must not jump to the end");
});

test("a candidate scroll queued behind Jim's tick still stops the follow", async (t) => {
  const { captions, nodes } = await setupCaptions(t, { scrollable: true });
  const bar = nodes.captionsBar;

  captions.updateCaptions("interviewer", LONG_JIM_TURN, "jim-1", {
    final: true,
  });
  for (let ticks = 0; ticks < 20; ticks++) t.mock.timers.tick(300);
  // Let the last follow's own event run, then scroll a moment before the next
  // tick, so the tick runs while the candidate's event is still queued.
  t.mock.timers.tick(16);
  t.mock.timers.tick(283);
  bar.scrollTo(0, { queued: true });

  finishJim(t, nodes, LONG_JIM_TURN);
  assert.equal(bar.scrollTop, 0, "the tick must not write over the scroll");
});

test("scrolling the candidate's own caption leaves Jim's follow alone", async (t) => {
  const { captions, nodes } = await setupCaptions(t, { scrollable: true });
  const bar = nodes.captionsBar;
  const reply = "I will count each value first and then pair them. ".repeat(2);

  captions.updateCaptions("you", "I will", "you-1");
  captions.updateCaptions("interviewer", LONG_JIM_TURN, "jim-1");
  for (let ticks = 0; ticks < 30; ticks++) t.mock.timers.tick(300);

  // In the ending wait's short bar the candidate's caption overflows too, and
  // they scroll it, not Jim's turn.
  bar.clientHeight = 30;
  captions.updateCaptions("you", reply, "you-1");
  t.mock.timers.tick(16);
  bar.scrollTo(0);

  captions.updateCaptions("interviewer", LONG_JIM_TURN, "jim-1");
  finishJim(t, nodes, LONG_JIM_TURN);
  assert.ok(atEnd(bar), "Jim's resumed reveal must still follow");
});

test("a finished interviewer turn outlives idle timers", async (t) => {
  const { captions, nodes } = await setupCaptions(t);

  captions.showCaptions();
  t.mock.timers.tick(11000);

  captions.updateCaptions("interviewer", "Think.", "jim-1", {
    final: true,
  });

  // The placeholder's old deadline must not hide the completed turn.
  t.mock.timers.tick(1000);
  assert.equal(nodes.captionsBar.hidden, false);

  t.mock.timers.tick(60000);
  assert.equal(nodes.captionsBar.hidden, false);
  assert.equal(nodes.captionsText.textContent, "[Jim]: Think.");
});

test("candidate speech replaces Jim without late revival", async (t) => {
  const { captions, nodes } = await setupCaptions(t);

  captions.updateCaptions("interviewer", "Use a hash map.", "jim-1", {
    final: true,
  });
  finishJim(t, nodes, "Use a hash map.");
  captions.updateCaptions("you", "I will count the values.", "you-1");

  assert.equal(
    nodes.captionsText.textContent,
    "[You]: I will count the values.",
  );

  captions.dismissCaptions();
  assert.equal(nodes.captionsBar.hidden, false);
  assert.equal(
    nodes.captionsText.textContent,
    "[You]: I will count the values.",
  );

  t.mock.timers.tick(1000);

  for (const final of [false, true]) {
    captions.updateCaptions(
      "interviewer",
      "Use a hash map and count each value.",
      "jim-1",
      { final },
    );
    assert.equal(
      nodes.captionsText.textContent,
      "[You]: I will count the values.",
    );
    assert.equal(nodes.captionsBar.hidden, false);
  }

  t.mock.timers.tick(10999);
  assert.equal(nodes.captionsBar.hidden, false);
  t.mock.timers.tick(1);
  assert.equal(nodes.captionsBar.hidden, true);
});

for (const final of [false, true]) {
  test(`a code edit during ${final ? "a final" : "an interim"} Jim reveal is remembered`, async (t) => {
    const { captions, nodes } = await setupCaptions(t);
    const text = "Use a hash map and count each value.";

    captions.updateCaptions("interviewer", text, "jim-1", { final });
    const beforeEdit = nodes.captionsText.textContent;

    captions.dismissCaptions();
    assert.equal(nodes.captionsBar.hidden, false);
    assert.equal(nodes.captionsText.textContent, beforeEdit);

    t.mock.timers.tick(300);
    assert.equal(nodes.captionsBar.hidden, false);
    assert.notEqual(nodes.captionsText.textContent, beforeEdit);

    captions.updateCaptions("interviewer", text, "jim-1", {
      final: true,
    });
    assert.equal(nodes.captionsBar.hidden, false);

    finishDismissal(t, nodes, text);

    for (const lateFinal of [false, true]) {
      captions.updateCaptions(
        "interviewer",
        `${text} Then scan the array.`,
        "jim-1",
        { final: lateFinal },
      );
      assert.equal(nodes.captionsBar.hidden, true);
    }

    t.mock.timers.tick(60000);
    assert.equal(nodes.captionsBar.hidden, true);
  });
}

test("a dismissed completed Jim turn stays hidden", async (t) => {
  const { captions, nodes } = await setupCaptions(t);

  captions.updateCaptions("interviewer", "Use a hash map.", "jim-1", {
    final: true,
  });
  finishJim(t, nodes, "Use a hash map.");
  captions.dismissCaptions();
  assert.equal(nodes.captionsBar.hidden, true);

  t.mock.timers.tick(300);
  assert.equal(nodes.captionsBar.hidden, true);

  for (const lateFinal of [false, true]) {
    captions.updateCaptions(
      "interviewer",
      "Use a hash map and count each value.",
      "jim-1",
      { final: lateFinal },
    );
    assert.equal(nodes.captionsBar.hidden, true);
  }

  captions.updateCaptions("interviewer", "Try sorting.", "jim-2", {
    final: true,
  });
  finishJim(t, nodes, "Try sorting.");
  assert.equal(nodes.captionsText.textContent, "[Jim]: Try sorting.");
  assert.equal(nodes.captionsBar.hidden, false);

  t.mock.timers.tick(60000);
  assert.equal(nodes.captionsBar.hidden, false);
});

test("a new Jim turn replaces the previous turn despite late updates", async (t) => {
  const { captions, nodes } = await setupCaptions(t);

  captions.updateCaptions("interviewer", "Use a hash map.", "jim-1", {
    final: true,
  });
  captions.updateCaptions("interviewer", "Try sorting.", "jim-2");
  assert.equal(nodes.captionsText.textContent, "[Jim]: Try sort");

  t.mock.timers.tick(300);
  captions.updateCaptions("interviewer", "Try sorting.", "jim-2", {
    final: true,
  });

  captions.updateCaptions(
    "interviewer",
    "Use a hash map and count each value.",
    "jim-1",
    { final: true },
  );
  assert.equal(nodes.captionsText.textContent, "[Jim]: Try sorting.");

  t.mock.timers.tick(60000);
  assert.equal(nodes.captionsBar.hidden, false);
});

for (const { name, final, broken } of [
  {
    name: "a complete final stream retains the caption",
    final: true,
    broken: false,
  },
  {
    name: "an interrupted final stream keeps partial captions temporary",
    final: true,
    broken: true,
  },
  {
    name: "an interim stream keeps captions temporary",
    final: false,
    broken: false,
  },
]) {
  test(name, async (t) => {
    const { captions, nodes } = await setupCaptions(t);
    const updates = [];
    const consume = loadInterviewFunction("consumeTranscript", {
      CLOSING_CAPTION_ATTRIBUTE,
      isCurrentAgent: () => true,
      responseWindowIndex: () => 0,
      updateTranscriptSegment: () => {},
      recordReplay: () => {},
      updateCaptions(speaker, text, id, options = {}) {
        updates.push(options.final === true);
        captions.updateCaptions(speaker, text, id, options);
      },
    });

    async function* chunks() {
      yield "Think";
      if (broken) throw new Error("stream interrupted");
      yield ".";
    }

    const reader = chunks();
    reader.info = {
      attributes: {
        "lk.segment_id": "jim-1",
        "lk.transcription_final": String(final),
      },
    };

    await consume({ localParticipant: { identity: "candidate" } }, reader, {
      identity: "jim",
    });

    assert.deepEqual(updates, broken ? [false, false] : [false, false, final]);
    assert.equal(
      nodes.captionsText.textContent,
      broken ? "[Jim]: Think" : "[Jim]: Think.",
    );

    t.mock.timers.tick(12000);
    assert.equal(nodes.captionsBar.hidden, broken || !final);
  });
}

test("only changed editor text dismisses Jim", async (t) => {
  const { captions, nodes } = await setupCaptions(t);
  const events = [];
  let input;
  nodes.editor = {
    value: "",
    addEventListener(type, handler) {
      assert.equal(type, "input");
      input = handler;
    },
  };
  const state = {
    language: "javascript",
    codeByLanguage: { javascript: "" },
  };

  const binding =
    functionBody(read("web/interview.js"), "workspaceEdited") + "\n}";
  input = new Function("scope", `with (scope) { return (${binding}); }`)({
    nodes,
    state,
    dismissCaptions: captions.dismissCaptions,
    // History is covered separately; this fixture isolates input side effects.
    replayingEditorHistory: true,
    drawingTurn: null,
    flushPendingLanguagePublish: () => events.push("language"),
    scheduleEditorPaint: () => events.push("paint"),
    flushPendingEditorPublish: () => events.push("publish"),
    codePublishTimer: null,
    CODE_PUBLISH_DEBOUNCE_MS: 300,
    setTimeout,
    clearTimeout,
  });

  captions.updateCaptions("interviewer", "Think.", "jim-1", {
    final: true,
  });
  assert.equal(nodes.captionsBar.hidden, false);
  assert.equal(typeof input, "function");

  input();
  assert.equal(nodes.captionsBar.hidden, false);
  assert.equal(state.codeByLanguage.javascript, "");
  assert.deepEqual(events, ["language", "paint"]);
  t.mock.timers.tick(300);
  assert.deepEqual(events, ["language", "paint", "publish"]);
  events.length = 0;

  nodes.editor.value = "const answer = 42;";
  input();
  assert.equal(nodes.captionsBar.hidden, true);
  assert.equal(state.codeByLanguage.javascript, "const answer = 42;");
  assert.deepEqual(events, ["language", "paint"]);

  t.mock.timers.tick(299);
  assert.deepEqual(events, ["language", "paint"]);
  t.mock.timers.tick(1);
  assert.deepEqual(events, ["language", "paint", "publish"]);

  captions.updateCaptions("interviewer", "Think about the input.", "jim-1", {
    final: true,
  });
  assert.equal(nodes.captionsBar.hidden, true);
  captions.updateCaptions("interviewer", "Try another approach.", "jim-2", {
    final: true,
  });
  finishJim(t, nodes, "Try another approach.");
  input();
  assert.equal(nodes.captionsBar.hidden, false);
  assert.equal(nodes.captionsText.textContent, "[Jim]: Try another approach.");
  t.mock.timers.tick(12000);
  assert.equal(nodes.captionsBar.hidden, false);
});

test("a candidate final replay does not dismiss Jim", async (t) => {
  const { captions, nodes } = await setupCaptions(t);
  const jimText = "Use a hash map and count each value.";

  captions.updateCaptions("you", "I will", "you-1");
  captions.updateCaptions("interviewer", jimText, "jim-1");
  const interimJimText = nodes.captionsText.textContent;

  const consume = loadInterviewFunction("consumeTranscript", {
    CLOSING_CAPTION_ATTRIBUTE,
    isCurrentAgent: () => true,
    responseWindowIndex: () => 0,
    updateTranscriptSegment: () => {},
    recordReplay: () => {},
    updateCaptions: captions.updateCaptions,
  });

  async function* chunks() {
    yield "I will count";
    yield " the values.";
  }

  const reader = chunks();
  reader.info = {
    attributes: {
      "lk.segment_id": "you-1",
      "lk.transcription_final": "true",
    },
  };

  await consume({ localParticipant: { identity: "candidate" } }, reader, {
    identity: "candidate",
  });

  assert.equal(nodes.captionsText.textContent, interimJimText);

  captions.updateCaptions("interviewer", jimText, "jim-1", {
    final: true,
  });
  finishJim(t, nodes, jimText);
  assert.equal(nodes.captionsText.textContent, `[Jim]: ${jimText}`);

  for (const final of [false, true]) {
    captions.updateCaptions(
      "you",
      "I will count the values and check their complements.",
      "you-1",
      { final },
    );
    assert.equal(nodes.captionsText.textContent, `[Jim]: ${jimText}`);
  }

  t.mock.timers.tick(12000);
  assert.equal(nodes.captionsBar.hidden, false);

  captions.updateCaptions("you", "I will compare complements.", "you-2");
  assert.equal(
    nodes.captionsText.textContent,
    "[You]: I will compare complements.",
  );
  t.mock.timers.tick(11999);
  assert.equal(nodes.captionsBar.hidden, false);
  t.mock.timers.tick(1);
  assert.equal(nodes.captionsBar.hidden, true);
});

test("candidate speech pauses a live Jim turn without retiring it", async (t) => {
  const { captions, nodes } = await setupCaptions(t);

  captions.updateCaptions("you", "I will", "you-1");
  captions.updateCaptions("interviewer", "Use a hash map.", "jim-1");
  captions.updateCaptions("you", "I will count the values.", "you-1");

  assert.equal(
    nodes.captionsText.textContent,
    "[You]: I will count the values.",
  );

  t.mock.timers.tick(300);
  assert.equal(
    nodes.captionsText.textContent,
    "[You]: I will count the values.",
  );

  const text = "Use a hash map and count each value.";
  captions.updateCaptions("interviewer", text, "jim-1", {
    final: true,
  });
  finishJim(t, nodes, text);

  t.mock.timers.tick(12000);
  assert.equal(nodes.captionsBar.hidden, false);
  assert.equal(nodes.captionsText.textContent, `[Jim]: ${text}`);
});

test("a final-only Jim turn still reveals gradually", async (t) => {
  const { captions, nodes } = await setupCaptions(t);

  captions.updateCaptions("interviewer", "Use a hash map.", "jim-1", {
    final: true,
  });

  assert.equal(nodes.captionsText.textContent, "[Jim]: Use a ha");
  assert.equal(nodes.captionsBar.hidden, false);

  t.mock.timers.tick(300);
  assert.equal(nodes.captionsText.textContent, "[Jim]: Use a hash map.");

  t.mock.timers.tick(12000);
  assert.equal(nodes.captionsBar.hidden, false);
});

for (const candidateId of ["you-1", null]) {
  test(`candidate speech retires a revealing final Jim turn (${candidateId ?? "no ID"})`, async (t) => {
    const { captions, nodes } = await setupCaptions(t);
    const text = "Use a hash map and count each value.";
    const candidateText = "I will count the values.";

    captions.updateCaptions("interviewer", text, "jim-1", {
      final: true,
    });
    assert.notEqual(nodes.captionsText.textContent, `[Jim]: ${text}`);

    captions.updateCaptions("you", candidateText, candidateId);
    assert.equal(nodes.captionsText.textContent, `[You]: ${candidateText}`);

    t.mock.timers.tick(300);
    assert.equal(nodes.captionsText.textContent, `[You]: ${candidateText}`);

    for (const final of [false, true]) {
      captions.updateCaptions(
        "interviewer",
        `${text} Then scan the array.`,
        "jim-1",
        { final },
      );
      assert.equal(nodes.captionsText.textContent, `[You]: ${candidateText}`);
      assert.equal(nodes.captionsBar.hidden, false);
    }

    t.mock.timers.tick(11699);
    assert.equal(nodes.captionsBar.hidden, false);
    t.mock.timers.tick(1);
    assert.equal(nodes.captionsBar.hidden, true);
  });
}

test("a new candidate segment retires a live Jim turn", async (t) => {
  const { captions, nodes } = await setupCaptions(t);
  const jimText = "Use a hash map and count each value.";
  const candidateText = "Now I will compare complements.";

  captions.updateCaptions("you", "I will count the values.", "you-1");
  captions.updateCaptions("interviewer", jimText, "jim-1");
  captions.updateCaptions("you", candidateText, "you-2");

  assert.equal(nodes.captionsText.textContent, `[You]: ${candidateText}`);

  t.mock.timers.tick(300);
  assert.equal(nodes.captionsText.textContent, `[You]: ${candidateText}`);

  for (const final of [false, true]) {
    captions.updateCaptions(
      "interviewer",
      `${jimText} Then scan the array.`,
      "jim-1",
      { final },
    );
    assert.equal(nodes.captionsText.textContent, `[You]: ${candidateText}`);
    assert.equal(nodes.captionsBar.hidden, false);
  }

  t.mock.timers.tick(11699);
  assert.equal(nodes.captionsBar.hidden, false);
  t.mock.timers.tick(1);
  assert.equal(nodes.captionsBar.hidden, true);
});

test("a pending code edit does not dismiss the next Jim turn", async (t) => {
  const { captions, nodes } = await setupCaptions(t);

  captions.updateCaptions(
    "interviewer",
    "Use a hash map and count each value.",
    "jim-1",
  );
  captions.dismissCaptions();

  captions.updateCaptions("interviewer", "Try sorting.", "jim-2", {
    final: true,
  });
  finishJim(t, nodes, "Try sorting.");

  t.mock.timers.tick(13000);
  assert.equal(nodes.captionsBar.hidden, false);
  assert.equal(nodes.captionsText.textContent, "[Jim]: Try sorting.");

  for (const final of [false, true]) {
    captions.updateCaptions(
      "interviewer",
      "Use a hash map and count each value. Then scan the array.",
      "jim-1",
      { final },
    );
    assert.equal(nodes.captionsBar.hidden, false);
    assert.equal(nodes.captionsText.textContent, "[Jim]: Try sorting.");
  }
});

test("a pending code edit preserves the candidate idle deadline", async (t) => {
  const { captions, nodes } = await setupCaptions(t);
  const jimText = "Use a hash map and count each value.";
  const candidateText = "I will count the values.";

  captions.updateCaptions("you", "I will", "you-1");
  captions.updateCaptions("interviewer", jimText, "jim-1");
  captions.updateCaptions("you", candidateText, "you-1");

  t.mock.timers.tick(11000);
  captions.dismissCaptions();
  assert.equal(nodes.captionsBar.hidden, false);
  assert.equal(nodes.captionsText.textContent, `[You]: ${candidateText}`);

  t.mock.timers.tick(999);
  assert.equal(nodes.captionsBar.hidden, false);
  t.mock.timers.tick(1);
  assert.equal(nodes.captionsBar.hidden, true);

  captions.updateCaptions("interviewer", jimText, "jim-1", {
    final: true,
  });
  assert.equal(nodes.captionsBar.hidden, false);

  finishDismissal(t, nodes, jimText);
  t.mock.timers.tick(60000);
  assert.equal(nodes.captionsBar.hidden, true);
});

function fakeUnclearButton() {
  return {
    hidden: true,
    disabled: false,
    title: "",
    attributes: {},
    click: null,
    setAttribute(name, value) {
      this.attributes[name] = value;
    },
    addEventListener(type, handler) {
      if (type === "click") this.click = handler;
    },
  };
}

async function setupUnclear(t) {
  const captions = await import(
    `../../web/captions.js?copy=${++captionCopies}`
  );
  const button = fakeUnclearButton();
  const nodes = {
    captionsText: { textContent: "" },
    captionsBar: { hidden: true },
    captionUnclear: button,
  };
  captions.initCaptions({ nodes });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  return { captions, button, nodes };
}

test("the Unclear button marks and unmarks the current Jim turn", async (t) => {
  const { captions, button } = await setupUnclear(t);

  captions.updateCaptions("interviewer", "Use a hash map.", "jim-1", {
    final: true,
  });
  assert.equal(button.hidden, false);

  button.click();
  assert.equal(button.attributes["aria-pressed"], "true");
  assert.deepEqual(captions.unclearLineIds(), ["jim-1"]);

  button.click();
  assert.equal(button.attributes["aria-pressed"], "false");
  assert.deepEqual(captions.unclearLineIds(), []);
});

test("candidate speech hides the Unclear button and a new Jim turn starts unmarked", async (t) => {
  const { captions, button } = await setupUnclear(t);

  captions.updateCaptions("interviewer", "Use a hash map.", "jim-1", {
    final: true,
  });
  button.click();
  captions.updateCaptions("you", "Okay.", "you-1");
  assert.equal(button.hidden, true);

  captions.updateCaptions("interviewer", "Try sorting.", "jim-2");
  assert.equal(button.hidden, false);
  assert.equal(button.attributes["aria-pressed"], "false");
  assert.deepEqual(captions.unclearLineIds(), ["jim-1"]);
});

test("a turn withdrawn as a stage direction drops its Unclear mark", async (t) => {
  const { captions, button } = await setupUnclear(t);

  captions.updateCaptions("interviewer", "Use a hash map.", "jim-1");
  button.click();
  assert.deepEqual(captions.unclearLineIds(), ["jim-1"]);
  // The turn turns out to read a stage direction: it leaves the bar, and the
  // candidate could no longer unmark it.
  captions.updateCaptions(
    "interviewer",
    "Use a hash map. [SYSTEM EVENT]",
    "jim-1",
  );
  assert.deepEqual(captions.unclearLineIds(), []);
});

test("the Unclear button stops marking at the cap", async (t) => {
  const { captions, button } = await setupUnclear(t);

  for (let turn = 1; turn <= MAX_UNCLEAR_LINES; turn++) {
    captions.updateCaptions("interviewer", `Line ${turn}.`, `jim-${turn}`, {
      final: true,
    });
    button.click();
  }
  assert.equal(captions.unclearLineIds().length, MAX_UNCLEAR_LINES);

  captions.updateCaptions("interviewer", "One more line.", "jim-extra", {
    final: true,
  });
  assert.equal(button.attributes["aria-disabled"], "true");
  button.click();
  assert.equal(captions.unclearLineIds().length, MAX_UNCLEAR_LINES);
  assert.ok(!captions.unclearLineIds().includes("jim-extra"));
});

function focusOn(button, nodes, editor = {}) {
  const document = { activeElement: button };
  button.ownerDocument = document;
  const target = (name, options = {}) => ({
    isConnected: true,
    disabled: false,
    ...options,
    focus() {
      document.activeElement = nodes[name];
    },
  });
  nodes.editor = target("editor", editor);
  nodes.board = target("board");
  return document;
}

test("candidate speech moves focus off the Unclear button it hides", async (t) => {
  const { captions, button, nodes } = await setupUnclear(t);
  const document = focusOn(button, nodes);

  captions.updateCaptions("interviewer", "Use a hash map.", "jim-1", {
    final: true,
  });
  button.click();
  assert.equal(document.activeElement, button);

  captions.updateCaptions("you", "Okay.", "you-1");
  assert.equal(button.hidden, true);
  assert.equal(document.activeElement, nodes.editor);
});

test("the cap leaves focus on the Unclear button it marks unavailable", async (t) => {
  const { captions, button, nodes } = await setupUnclear(t);
  const document = focusOn(button, nodes);

  for (let turn = 1; turn <= MAX_UNCLEAR_LINES; turn++) {
    captions.updateCaptions("interviewer", `Line ${turn}.`, `jim-${turn}`, {
      final: true,
    });
    button.click();
  }
  assert.equal(document.activeElement, button);

  captions.updateCaptions("interviewer", "One more line.", "jim-extra", {
    final: true,
  });
  assert.equal(button.attributes["aria-disabled"], "true");
  assert.equal(document.activeElement, button);
});

test("the idle timeout moves focus off the Unclear button it hides", async (t) => {
  const { captions, button, nodes } = await setupUnclear(t);
  const document = focusOn(button, nodes);

  // A Jim turn that never turns final keeps the idle timeout armed.
  captions.updateCaptions("interviewer", "Go on.", "jim-1");
  t.mock.timers.tick(12000);
  assert.equal(nodes.captionsBar.hidden, true);
  assert.equal(document.activeElement, nodes.editor);
});

test("a code edit moves focus off the Unclear button it hides", async (t) => {
  const { captions, button, nodes } = await setupUnclear(t);
  const document = focusOn(button, nodes);

  captions.updateCaptions("interviewer", "Use a hash map.", "jim-1", {
    final: true,
  });
  t.mock.timers.tick(1000);
  captions.dismissCaptions();
  assert.equal(nodes.captionsBar.hidden, true);
  assert.equal(document.activeElement, nodes.editor);
});

for (const [name, editor] of [
  ["disabled", { disabled: true }],
  ["removed", { isConnected: false }],
]) {
  test(`focus skips a ${name} editor for the board`, async (t) => {
    const { captions, button, nodes } = await setupUnclear(t);
    const document = focusOn(button, nodes, editor);

    captions.updateCaptions("interviewer", "Go on.", "jim-1", { final: true });
    captions.updateCaptions("you", "Okay.", "you-1");
    assert.equal(document.activeElement, nodes.board);
  });
}

test("a mouse click on Unclear hands focus back to the editor", async (t) => {
  const { captions, button, nodes } = await setupUnclear(t);
  const document = focusOn(button, nodes);

  captions.updateCaptions("interviewer", "Go on.", "jim-1", { final: true });
  button.click({ detail: 1 });
  assert.equal(button.attributes["aria-pressed"], "true");
  assert.equal(document.activeElement, nodes.editor);
});

test("Space or Enter on Unclear keeps focus on the button", async (t) => {
  const { captions, button, nodes } = await setupUnclear(t);
  const document = focusOn(button, nodes);

  captions.updateCaptions("interviewer", "Go on.", "jim-1", { final: true });
  button.click({ detail: 0 });
  assert.equal(button.attributes["aria-pressed"], "true");
  assert.equal(document.activeElement, button);
});
test("clearCaptions stops an active reveal, suppresses late chunks, and allows closing lines", async (t) => {
  const { captions, nodes } = await setupCaptions(t);
  const opening = "Hi, I'm Jim. Your task is to build a shortlist of fares.";
  captions.updateCaptions("interviewer", opening, "turn-1");
  t.mock.timers.tick(300);
  assert.equal(nodes.captionsBar.hidden, false);
  assert.notEqual(nodes.captionsText.textContent, `[Jim]: ${opening}`);

  captions.clearCaptions();
  assert.equal(nodes.captionsBar.hidden, true);
  assert.equal(nodes.captionsText.textContent, "");

  // Advancing timers or receiving late chunks for the retired turn must not
  // re-show the pre-end caption.
  t.mock.timers.tick(3000);
  captions.updateCaptions("interviewer", `${opening} Ask anything.`, "turn-1", {
    final: true,
  });
  t.mock.timers.tick(300);
  assert.equal(nodes.captionsBar.hidden, true);
  assert.equal(nodes.captionsText.textContent, "");

  // Untagged new turns after End (flushed before the notice or buffered across
  // SignalReconnecting) stay suppressed on the ending overlay.
  captions.updateCaptions(
    "interviewer",
    "One more pre-end prompt.",
    "turn-pre-end-late",
    { final: true },
  );
  t.mock.timers.tick(300);
  assert.equal(nodes.captionsBar.hidden, true);
  assert.equal(nodes.captionsText.textContent, "");

  // Closing lines carry the closing flag and display normally.
  const closing = "Thanks for walking through your solution today.";
  captions.updateCaptions("interviewer", closing, "turn-closing", {
    final: true,
    closing: true,
  });
  finishJim(t, nodes, closing);
  assert.equal(nodes.captionsBar.hidden, false);
});

test("clearCaptions hides a persistent turn while preserving unclear line marks", async (t) => {
  const { captions, button, nodes } = await setupUnclear(t);

  const line = "Feel free to review the code or ask any last questions.";
  captions.updateCaptions("interviewer", line, "turn-final", { final: true });
  finishJim(t, nodes, line);
  button.click({ detail: 0 });
  assert.deepEqual(captions.unclearLineIds(), ["turn-final"]);

  // Without editing code, the turn stays persistent until cleared on end.
  t.mock.timers.tick(15000);
  assert.equal(nodes.captionsBar.hidden, false);

  captions.clearCaptions();
  assert.equal(nodes.captionsBar.hidden, true);
  assert.equal(nodes.captionsText.textContent, "");
  assert.equal(button.hidden, true);
  assert.deepEqual(captions.unclearLineIds(), ["turn-final"]);
});

test("stage-direction leak after clearCaptions still drops its unclear mark", async (t) => {
  const { captions, button } = await setupUnclear(t);

  captions.updateCaptions("interviewer", "Checking your solution", "turn-leak");
  t.mock.timers.tick(300);
  button.click({ detail: 0 });
  assert.deepEqual(captions.unclearLineIds(), ["turn-leak"]);

  captions.clearCaptions();
  assert.deepEqual(captions.unclearLineIds(), ["turn-leak"]);

  // A late chunk of the retired turn reveals a stage-direction leak; the mark
  // must be dropped so the hidden line is not saved as unclear in the report.
  captions.updateCaptions(
    "interviewer",
    "[SYSTEM EVENT] candidate paused",
    "turn-leak",
    { final: true },
  );
  assert.deepEqual(captions.unclearLineIds(), []);
});

test("clearCaptions suppresses a stream opened before End whose first chunk lands after", async (t) => {
  const { captions, nodes } = await setupCaptions(t);
  const consume = loadInterviewFunction("consumeTranscript", {
    CLOSING_CAPTION_ATTRIBUTE,
    isCurrentAgent: () => true,
    responseWindowIndex: () => 0,
    updateTranscriptSegment: () => {},
    recordReplay: () => {},
    updateCaptions: captions.updateCaptions,
  });
  const room = { localParticipant: { identity: "candidate" } };
  const agent = { identity: "agent" };

  let releaseStale;
  const staleGate = new Promise((resolve) => {
    releaseStale = resolve;
  });
  async function* staleChunks() {
    await staleGate;
    yield "Before you go, consider the space trade-off.";
  }
  const staleReader = staleChunks();
  staleReader.info = {
    attributes: {
      "lk.segment_id": "pre-end-1",
      "lk.transcription_final": "true",
    },
  };

  // Start consuming before End while the first chunk is still held.
  const staleDone = consume(room, staleReader, agent);
  captions.clearCaptions();

  // First chunk of the pre-end reader arrives after End.
  releaseStale();
  await staleDone;
  assert.equal(nodes.captionsBar.hidden, true);
  assert.equal(nodes.captionsText.textContent, "");
  t.mock.timers.tick(15000);
  assert.equal(nodes.captionsBar.hidden, true);
  assert.equal(nodes.captionsText.textContent, "");

  // A pre-end stream that opens AFTER local End (e.g., flushed before the
  // notice or buffered during SignalReconnecting) without the closing attribute
  // stays suppressed on the ending overlay.
  async function* postEndUnmarkedChunks() {
    yield "Still flushing the previous question.";
  }
  const postEndUnmarkedReader = postEndUnmarkedChunks();
  postEndUnmarkedReader.info = {
    attributes: {
      "lk.segment_id": "pre-end-2",
      "lk.transcription_final": "true",
    },
  };
  await consume(room, postEndUnmarkedReader, agent);
  t.mock.timers.tick(15000);
  assert.equal(nodes.captionsBar.hidden, true);
  assert.equal(nodes.captionsText.textContent, "");

  // A closing-line stream tagged after `interview_ending` still shows on the
  // lifted stage.
  async function* closingChunks() {
    yield "Thanks for your time today.";
  }
  const closingReader = closingChunks();
  closingReader.info = {
    attributes: {
      "lk.segment_id": "closing-1",
      "lk.transcription_final": "true",
      [CLOSING_CAPTION_ATTRIBUTE]: "true",
    },
  };
  await consume(room, closingReader, agent);
  finishJim(t, nodes, "Thanks for your time today.");
  assert.equal(nodes.captionsBar.hidden, false);
});

test("clearCaptions retires an active candidate caption", async (t) => {
  const { captions, nodes } = await setupCaptions(t);
  captions.updateCaptions(
    "you",
    "Let me trace the edge cases first.",
    "cand-1",
  );
  assert.equal(nodes.captionsBar.hidden, false);

  captions.clearCaptions();
  assert.equal(nodes.captionsBar.hidden, true);
  assert.equal(nodes.captionsText.textContent, "");

  captions.updateCaptions(
    "you",
    "Let me trace the edge cases first, actually.",
    "cand-1",
    { finalStream: true },
  );
  assert.equal(nodes.captionsBar.hidden, true);
  assert.equal(nodes.captionsText.textContent, "");
});

test("endInterview clears a focused live caption and opens the ending overlay", async (t) => {
  const { captions, button, nodes } = await setupUnclear(t);
  const document = focusOn(button, nodes);
  let endingHidden = true;
  let barHiddenWhenEndingOpened = null;
  const { endInterview, published } = loadEnding(captions, nodes, {
    id: "ending-overlay",
    get hidden() {
      return endingHidden;
    },
    set hidden(value) {
      if (value === false) {
        barHiddenWhenEndingOpened = nodes.captionsBar.hidden;
      }
      endingHidden = value;
    },
  });
  captions.updateCaptions("interviewer", "Use a hash map.", "jim-1", {
    final: true,
  });
  t.mock.timers.tick(300);
  assert.equal(button.hidden, false);
  button.click({ detail: 0 });
  assert.equal(document.activeElement, button);

  endInterview("candidate_ended");
  for (let i = 0; i < 20; i += 1) await Promise.resolve();

  assert.equal(nodes.captionsBar.hidden, true);
  assert.equal(nodes.captionsText.textContent, "");
  assert.equal(button.hidden, true);
  assert.equal(document.activeElement, nodes.editor);
  assert.equal(nodes.ending.id, "ending-overlay");
  assert.equal(nodes.ending.hidden, false);
  assert.equal(nodes.skipReport.hidden, false);
  assert.equal(barHiddenWhenEndingOpened, true);
  assert.equal(published.length, 1);
  assert.equal(published[0].topic, "control");
  assert.equal(published[0].payload.type, "end_interview");
  assert.equal(published[0].payload.reason, "candidate_ended");

  // The interrupted reveal timer must not bring the caption back while the
  // ending overlay is open.
  t.mock.timers.tick(15000);
  assert.equal(nodes.captionsBar.hidden, true);
  assert.equal(nodes.captionsText.textContent, "");
  assert.equal(nodes.ending.hidden, false);
});

function loadEnding(
  captions,
  nodes,
  ending = { id: "ending-overlay", hidden: true },
) {
  Object.assign(nodes, {
    mutedSpeechReminder: { hidden: false },
    frameworkHint: { hidden: false },
    ending,
    end: { disabled: false },
    forceReport: { hidden: true },
    skipReport: { hidden: true },
    endingDetail: { textContent: "" },
    endingElapsed: { textContent: "" },
  });
  const published = [];
  const { endInterview } = loadInterview(
    ["startupPending", "endInterview"],
    endInterviewScope({
      exampleBoard: { finish: () => undefined },
      nodes,
      clearCaptions: captions.clearCaptions,
      roomInterviewer: () => ({ identity: "agent" }),
      publish: (topic, payload) => {
        published.push({ topic, payload });
        return true;
      },
      endInterviewPayload: (reason, code, language) => ({
        type: "end_interview",
        reason,
        code,
        language,
      }),
      providerUiState: (id) => ({ message: id }),
      setTimeout,
    }),
  );
  return { endInterview, published };
}

test("endInterview with sendEnd false clears live captions without publishing end_interview", async (t) => {
  const { captions, nodes } = await setupCaptions(t);
  const { endInterview, published } = loadEnding(captions, nodes);
  captions.updateCaptions("interviewer", "Let us wrap up.", "jim-1", {
    final: true,
  });
  t.mock.timers.tick(300);
  assert.equal(nodes.captionsBar.hidden, false);
  endInterview("interview_complete", { sendEnd: false });
  for (let i = 0; i < 20; i += 1) await Promise.resolve();

  assert.equal(nodes.captionsBar.hidden, true);
  assert.equal(nodes.captionsText.textContent, "");
  assert.equal(nodes.ending.hidden, false);
  assert.equal(nodes.skipReport.hidden, false);
  assert.deepEqual(published, []);

  t.mock.timers.tick(15000);
  assert.deepEqual(published, []);
});

test("reportRenderFailed while live clears the caption before opening the ending overlay", async (t) => {
  const { captions, nodes } = await setupCaptions(t);
  let endingHidden = true;
  let barHiddenWhenEndingOpened = null;
  Object.assign(nodes, {
    report: { hidden: false },
    ending: {
      get hidden() {
        return endingHidden;
      },
      set hidden(value) {
        if (value === false) {
          barHiddenWhenEndingOpened = nodes.captionsBar.hidden;
        }
        endingHidden = value;
      },
    },
    endingDetail: { textContent: "" },
    leaveRoom: { hidden: true },
    forceReport: { hidden: true },
    skipReport: { hidden: false },
  });

  captions.updateCaptions(
    "interviewer",
    "Walk through your complexity.",
    "jim-1",
    {
      final: true,
    },
  );
  t.mock.timers.tick(300);
  assert.equal(nodes.captionsBar.hidden, false);

  const state = {
    phase: "live",
    reportUnreadable: false,
    reportReceiving: true,
  };
  const reportRenderFailed = loadInterviewFunction("reportRenderFailed", {
    console: { warn: () => {} },
    state,
    stopEndingClock: () => {},
    stopEndingEscape: () => {},
    clearCaptions: captions.clearCaptions,
    nodes,
    providerUiState: () => ({ message: "Could not display report." }),
  });

  reportRenderFailed(new Error("boom"), { offlineSummary: true });

  assert.equal(nodes.ending.hidden, false);
  assert.equal(barHiddenWhenEndingOpened, true);
  assert.equal(nodes.captionsBar.hidden, true);
  assert.equal(nodes.captionsText.textContent, "");

  t.mock.timers.tick(15000);
  assert.equal(nodes.captionsBar.hidden, true);
  assert.equal(nodes.captionsText.textContent, "");

  captions.updateCaptions(
    "interviewer",
    "Thank you for your time today.",
    "jim-closing-after-render-failed",
    { closing: true, final: true },
  );
  t.mock.timers.tick(300);
  assert.equal(nodes.captionsBar.hidden, true);
  if (nodes.captionUnclear) assert.equal(nodes.captionUnclear.hidden, true);
  assert.equal(nodes.captionsText.textContent, "");
});

test("renderReport clears a mid-reveal farewell and rejects later closing streams", async (t) => {
  const { captions, nodes } = await setupCaptions(t);
  Object.assign(nodes, {
    ending: { hidden: false },
    report: { hidden: true, innerHTML: "" },
  });

  captions.updateCaptions(
    "interviewer",
    "Thank you for your time today, your report is on the way.",
    "jim-farewell-mid-reveal",
    { closing: true, final: true },
  );
  t.mock.timers.tick(300);
  assert.equal(nodes.captionsBar.hidden, false);

  const state = {
    report: { summary: "ok" },
    language: "javascript",
    categoryComparison: null,
    reportSaveComplete: true,
    transcript: new Map(),
    categoryComparisonReady: null,
  };
  const renderReport = loadInterviewFunction("renderReport", {
    strict: false,
    updateRunAvailability: () => {},
    editorFind: { syncLock: () => {} },
    stopAvatar: () => {},
    stopLocalMedia: () => {},
    audioPlayback: { setRoom: () => {} },
    stopEndingClock: () => {},
    clearCaptions: captions.clearCaptions,
    clearCandidateCases: () => {},
    state,
    nodes,
    reportMarkup: () => "<section>report</section>",
    problem: { title: "Two Sum", page: "two-sum" },
    currentCode: () => "",
    finalBoardImage: () => null,
    exampleBoard: null,
    board: { snapshots: [] },
    unclearLines: () => [],
    syncPracticeFocusButtons: () => {},
    mountFinalCodeCopy: () => {},
    loadOriginalProblem: async () => {},
    localRecording: { finish: () => {} },
    interviewLoop: "coding_only",
    mountBehavioralReview: () => {},
    updateCategoryComparison: () => Promise.resolve(),
  });

  renderReport();

  assert.equal(nodes.report.hidden, false);
  assert.equal(nodes.captionsBar.hidden, true);
  if (nodes.captionUnclear) assert.equal(nodes.captionUnclear.hidden, true);
  assert.equal(nodes.captionsText.textContent, "");

  // Mid-reveal and idle timers from the cleared farewell must not reopen the bar.
  t.mock.timers.tick(15000);
  assert.equal(nodes.captionsBar.hidden, true);
  assert.equal(nodes.captionsText.textContent, "");

  // A new closing-tagged stream whose first chunk lands after renderReport is rejected.
  captions.updateCaptions(
    "interviewer",
    "Best of luck with the rest of your interviews.",
    "jim-closing-after-report",
    { closing: true, final: true },
  );
  t.mock.timers.tick(300);
  assert.equal(nodes.captionsBar.hidden, true);
  if (nodes.captionUnclear) assert.equal(nodes.captionUnclear.hidden, true);
  assert.equal(nodes.captionsText.textContent, "");
});
