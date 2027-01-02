// Run with: node --test tests/browser/replay-feed.test.js
//
// The replay feed's answer to a 429, run rather than read: a fixed one-second
// retry passes every text check and still asks the server again sixty times
// inside the window it named.

import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { failFetchWith, stallFetch } from "./source.js";

const replayFeed = await import("../../web/replay-feed.js");
// Shared with browser_replay_event_limits_match_the_server, which gives the same
// payloads to the server's parser.
const eventLimits = JSON.parse(
  readFileSync(
    new URL("../fixtures/replay-event-limits.json", import.meta.url),
    "utf8",
  ),
);

const real = {
  now: Date.now,
  setTimeout: globalThis.setTimeout,
  clearTimeout: globalThis.clearTimeout,
  fetch: globalThis.fetch,
};

function assertNothingFake() {
  for (const [name, value] of Object.entries(real)) {
    const installed = name === "now" ? Date.now : globalThis[name];
    assert.equal(installed, value, `an earlier test left a fake ${name}`);
  }
}

// Not afterEach, which runs before the `t.after` hooks that restore them.
beforeEach(assertNothingFake);

const startFeed = (feed) =>
  feed.initReplay({
    state: { interviewId: "i1" },
    nodes: {},
    recordingEnabled: true,
    consentVersion: "v1",
    replayVersion: 1,
  });

test("every stage restatement carries the committed avatar selection", async (t) => {
  const feed = await import("../../web/replay-feed.js?avatar-selection");
  const originalFetch = globalThis.fetch;
  const posts = [];
  globalThis.fetch = async (_url, init) => {
    posts.push(...JSON.parse(init.body).events);
    return { status: 204, headers: { get: () => null } };
  };
  t.after(() => {
    feed.closeReplay();
    globalThis.fetch = originalFetch;
  });
  feed.initReplay({
    state: {
      interviewId: "i-avatar",
      interviewerAvatar: "jim-business-male-04",
    },
    nodes: {
      title: { textContent: "A problem" },
      meta: { textContent: "Python" },
    },
    recordingEnabled: true,
    consentVersion: "v1",
    replayVersion: 1,
  });
  feed.recordStage();
  await feed.flushReplay();
  feed.recordStageTick(300);
  await feed.flushReplay();
  assert.equal(posts.length, 2);
  assert.deepEqual(
    posts.map(({ payload }) => payload.avatarId),
    ["jim-business-male-04", "jim-business-male-04"],
  );
  assert.equal(posts[1].payload.remainingSeconds, 300);
});

function fakeClock() {
  const real = {
    now: Date.now,
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
  };
  let now = 0;
  let nextId = 1;
  const pending = new Map();
  Date.now = () => now;
  globalThis.setTimeout = (fn, ms) => {
    pending.set(nextId, { at: now + ms, fn });
    return nextId++;
  };
  globalThis.clearTimeout = (id) => pending.delete(id);
  return {
    waiting: () => pending.size,
    scheduled: () => nextId - 1,
    tick(ms) {
      now += ms;
      for (const [id, timer] of [...pending]) {
        if (timer.at > now) continue;
        pending.delete(id);
        timer.fn();
      }
    },
    restore() {
      Date.now = real.now;
      globalThis.setTimeout = real.setTimeout;
      globalThis.clearTimeout = real.clearTimeout;
    },
  };
}

/// Once per test or subtest: `t.after` hooks run in the order they were added,
/// so a second call would restore the first call's fakes.
async function heldFeed(t, tag, respond) {
  const feed = await import(`../../web/replay-feed.js?${tag}`);
  const clock = fakeClock();
  const restore = failFetchWith(respond);
  t.after(() => {
    feed.closeReplay();
    restore();
    clock.restore();
  });
  startFeed(feed);
  return { feed, clock };
}

/// The frames of `kind` posted after a hold that queued an earlier frame and
/// then `payload`, which has to be over one post for the queue to compact.
async function framesAfterHold(t, tag, kind, payload) {
  const posts = [];
  const { feed, clock } = await heldFeed(t, tag, async (_url, init) => {
    posts.push(JSON.parse(init.body).events);
    return {
      status: posts.length === 1 ? 429 : 204,
      headers: { get: () => "30" },
    };
  });
  feed.recordReplay("transcript", {});
  await feed.flushReplay();
  feed.recordReplay(kind, { earlier: true });
  feed.recordReplay(kind, payload);
  clock.tick(30_000);
  await new Promise(setImmediate);
  clock.tick(1_000);
  await new Promise(setImmediate);
  assert.equal(clock.waiting(), 0);
  return posts
    .slice(1)
    .flat()
    .filter((event) => event.kind === kind)
    .map((event) => event.payload);
}

test("replay-feed waits out Retry-After", async () => {
  const clock = fakeClock();
  const posts = [];
  const statuses = [429, 204];
  globalThis.fetch = async (_url, init) => {
    posts.push(JSON.parse(init.body).events.length);
    const status = statuses.shift();
    return {
      status,
      headers: { get: (name) => (name === "Retry-After" ? "30" : null) },
    };
  };
  try {
    replayFeed.initReplay({
      state: { interviewId: "i1" },
      nodes: {},
      recordingEnabled: true,
      consentVersion: "v1",
      replayVersion: 1,
    });
    replayFeed.recordReplay("lifecycle", { state: "started" });
    await replayFeed.flushReplay();
    assert.deepEqual(posts, [1], "the first batch is refused");

    replayFeed.recordReplay("lifecycle", { state: "still_here" });
    await replayFeed.flushReplay();
    assert.deepEqual(posts, [1], "a flush inside the window sends nothing");

    for (let second = 1; second < 30; second += 1) {
      clock.tick(1000);
      await new Promise(setImmediate);
    }
    assert.deepEqual(
      posts,
      [1],
      "nor does any timer before the window has passed",
    );

    clock.tick(1000);
    await new Promise(setImmediate);
    assert.deepEqual(
      posts,
      [1, 2],
      "then the kept batch goes, with what queued behind it",
    );
  } finally {
    replayFeed.closeReplay();
    clock.restore();
    globalThis.fetch = real.fetch;
  }
});

test("replay-feed compacts restates while repeated 429s hold more than one post", async (t) => {
  const posts = [];
  const { feed, clock } = await heldFeed(t, "held", async (_url, init) => {
    posts.push(JSON.parse(init.body).events);
    return {
      status: posts.length <= 2 ? 429 : 204,
      headers: { get: () => "30" },
    };
  });
  // Two buffers fit in characters but exceed the budget in UTF-8 bytes.
  const buffer = (n) => "é".repeat(17_000) + n;
  feed.recordReplay("stage", { title: "initial" });
  feed.recordReplay("editor", { code: buffer(0) });
  await feed.flushReplay();

  const evidence = [];
  for (const n of [1, 2]) {
    const scheduled = clock.scheduled();
    for (const kind of ["transcript", "tests", "board", "avatar"]) {
      feed.recordReplay(kind, { n });
      evidence.push([kind, n]);
    }
    feed.recordReplay("stage", { title: String(n) });
    feed.recordReplay("editor", { code: buffer(n) });
    assert.equal(
      clock.scheduled(),
      scheduled,
      "the retry timer was not replaced",
    );
    clock.tick(29_999);
    await new Promise(setImmediate);
    assert.equal(posts.length, n);
    clock.tick(1);
    await new Promise(setImmediate);
    assert.equal(posts.length, n + 1);
    const events = posts[n];
    assert.deepEqual(
      events.slice(0, -2).map(({ kind, payload }) => [kind, payload.n]),
      evidence,
    );
    assert.equal(events.at(-2).kind, "stage");
    assert.equal(events.at(-2).payload.title, String(n));
    assert.equal(events.at(-1).kind, "editor");
    assert.equal(events.at(-1).payload.code, buffer(n));
  }
  assert.equal(clock.waiting(), 0);
});

test("replay-feed compacts a held queue over the count limit, whichever kind crosses it", async (t) => {
  const posts = [];
  const { feed, clock } = await heldFeed(
    t,
    "held-count",
    async (_url, init) => {
      posts.push(JSON.parse(init.body).events.map(({ payload }) => payload));
      return {
        status: posts.length <= 2 ? 429 : 204,
        headers: { get: () => "30" },
      };
    },
  );
  const lines = Array.from({ length: 40 }, (_, n) => ({ n }));
  feed.recordReplay("transcript", { n: -1 });
  await feed.flushReplay();
  // A transcript line is the 33rd event, so the queue has to compact on it.
  feed.recordReplay("editor", { code: "1" });
  feed.recordReplay("editor", { code: "2" });
  for (const line of lines.slice(0, 30)) feed.recordReplay("transcript", line);
  clock.tick(30_000);
  await new Promise(setImmediate);
  assert.deepEqual(posts[1], [{ n: -1 }, { code: "2" }, ...lines.slice(0, 30)]);
  // Already over on evidence alone, so only the next restate can shrink it.
  for (const line of lines.slice(30)) feed.recordReplay("transcript", line);
  feed.recordReplay("editor", { code: "3" });
  clock.tick(30_000);
  await new Promise(setImmediate);
  clock.tick(1_000);
  await new Promise(setImmediate);
  assert.deepEqual(posts.slice(2).flat(), [{ n: -1 }, ...lines, { code: "3" }]);
  assert.equal(clock.waiting(), 0);
});

test("replay-feed keeps the last sendable edit when a held edit exceeds the server cap", async (t) => {
  const limit = 256 * 1024;
  const bodies = [];
  const { feed, clock } = await heldFeed(t, "held-size", async (_url, init) => {
    bodies.push(init.body);
    return {
      status: bodies.length === 1 ? 429 : 204,
      headers: { get: () => "30" },
    };
  });
  feed.recordReplay("editor", { code: "" });
  await feed.flushReplay();
  // The empty edit measures the envelope and the single-event body framing.
  const code = "x".repeat(limit - Buffer.byteLength(bodies[0]));
  feed.recordReplay("editor", { code });
  feed.recordReplay("editor", { code: code + "x" });
  clock.tick(30_000);
  await new Promise(setImmediate);
  assert.equal(clock.waiting(), 0);
  assert.equal(bodies.length, 2);
  assert.equal(Buffer.byteLength(bodies[1]), limit);
  assert.deepEqual(
    JSON.parse(bodies[1]).events.map(({ payload }) => payload),
    [{ code }],
  );
});

test("replay-feed sends the end without a post for any edit the server refuses", async (t) => {
  const budget = 64 * 1024;
  const posts = [];
  const bodies = [];
  const { feed, clock } = await heldFeed(t, "held-end", async (_url, init) => {
    bodies.push(init.body);
    const sent = JSON.parse(init.body).events.map(({ payload }) => payload);
    posts.push([
      Date.now(),
      ...sent.map(
        ({ code, text, state }) => code?.slice(0, 5) ?? text ?? state,
      ),
    ]);
    return {
      status: bodies.length === 1 ? 429 : 204,
      headers: { get: () => "30" },
    };
  });
  const seconds = async (count) => {
    for (let second = 0; second < count; second += 1) {
      clock.tick(1_000);
      await new Promise(setImmediate);
    }
  };
  feed.recordReplay("transcript", { text: "line" });
  await feed.flushReplay();
  feed.recordReplay("editor", { code: "small" });
  for (const n of [1, 2, 3, 4, 5]) {
    await seconds(1);
    feed.recordReplay("editor", { code: `big ${n}`.padEnd(300_000, "x") });
  }
  feed.recordReplay("lifecycle", { state: "ended" });
  void feed.flushReplay();
  await seconds(27);
  assert.deepEqual(posts.splice(0), [
    [0, "line"],
    [30_000, "line", "small", "ended"],
  ]);
  assert.equal(clock.waiting(), 0);

  // The queue is empty, so any bytes a dropped edit left counted, or gave back
  // twice, would move the size that posts at once instead of on the timer.
  feed.recordReplay("transcript", { text: "" });
  await seconds(1);
  const empty = Buffer.byteLength(bodies.at(-1));
  for (const over of [0, 1]) {
    posts.length = 0;
    feed.recordReplay("transcript", {
      text: "x".repeat(budget - empty + over),
    });
    await new Promise(setImmediate);
    assert.equal(posts.length, over, `${over} over the budget`);
    await seconds(1);
    assert.equal(Buffer.byteLength(bodies.at(-1)), budget + over);
  }
});

test("replay-feed drops every refused frame and keeps the last good one of its kind", async (t) => {
  const posts = [];
  const { feed, clock } = await heldFeed(
    t,
    "held-refused-kinds",
    async (_url, init) => {
      posts.push(
        JSON.parse(init.body).events.map(({ kind, payload }) => [
          kind,
          payload.n,
        ]),
      );
      return {
        status: posts.length === 1 ? 429 : 204,
        headers: { get: () => "30" },
      };
    },
  );
  feed.recordReplay("transcript", { n: 0 });
  await feed.flushReplay();
  const text = "x".repeat(300_000);
  feed.recordReplay("editor", { n: 1, text });
  feed.recordReplay("editor", { n: 2 });
  for (const n of [3, 4]) {
    feed.recordReplay("editor", { n, text });
    feed.recordReplay("stage", { n, text });
  }
  clock.tick(30_000);
  await new Promise(setImmediate);
  assert.equal(clock.waiting(), 0);
  assert.deepEqual(posts.slice(1), [
    [
      ["transcript", 0],
      ["editor", 2],
    ],
  ]);
});

test("replay-feed posts nothing and arms no timer when every held frame is refused", async (t) => {
  const big = { code: "x".repeat(300_000) };
  // Fits one post, but not once each string is replaced.
  const media = { code: Array(5_000).fill("data:") };
  for (const { name, inFlight = [], held = [] } of [
    { name: "the refused post alone" },
    { name: "one more during the post", inFlight: [media] },
    { name: "one more during the hold", held: [big] },
    {
      name: "two during the hold that fit one post each",
      held: [media, media],
    },
  ]) {
    await t.test(name, async (t) => {
      const posts = [];
      const { feed, clock } = await heldFeed(t, name, async (_url, init) => {
        posts.push([
          Date.now(),
          ...JSON.parse(init.body).events.map(({ kind }) => kind),
        ]);
        if (Date.now()) return { status: 204 };
        for (const payload of inFlight) feed.recordReplay("editor", payload);
        return { status: 429, headers: { get: () => "30" } };
      });
      const seconds = async (count) => {
        for (let second = 0; second < count; second += 1) {
          clock.tick(1_000);
          await new Promise(setImmediate);
        }
      };
      feed.recordReplay("editor", big);
      await new Promise(setImmediate);
      for (const payload of held) feed.recordReplay("editor", payload);
      assert.equal(clock.waiting(), 0);

      await seconds(10);
      // Not flushed by hand, so it needs a timer of its own.
      feed.recordReplay("lifecycle", { state: "ended" });
      await seconds(20);
      assert.deepEqual(posts.splice(0), [
        [0, "editor"],
        [30_000, "lifecycle"],
      ]);
      assert.equal(clock.waiting(), 0);
      await feed.flushReplay();
      feed.recordReplay("transcript", { text: "later" });
      await seconds(1);
      assert.deepEqual(posts, [[31_000, "transcript"]]);
      assert.equal(clock.waiting(), 0);
    });
  }
});

test("replay-feed stops on a 413 for the quota and on no other", async (t) => {
  for (const [code, sent] of [
    ["replay_event_too_large", ["refused", "next"]],
    ["replay_batch_too_large", ["refused", "next"]],
    ["replay_quota_exceeded", ["refused"]],
  ]) {
    await t.test(code, async (t) => {
      const posts = [];
      const { feed } = await heldFeed(t, code, async (_url, init) => {
        posts.push(...JSON.parse(init.body).events.map((e) => e.payload.text));
        return { status: 413, json: async () => ({ code }) };
      });
      for (const text of ["refused", "next"]) {
        feed.recordReplay("transcript", { text });
        await feed.flushReplay();
      }
      assert.deepEqual(posts, sent);
    });
  }
});

for (const { name, kind, fields, stored } of eventLimits) {
  test(`replay-feed ${stored ? "drops" : "keeps"} an earlier ${kind} frame before ${name}`, async (t) => {
    const payload = Object.fromEntries(
      Object.entries(fields).map(([key, [text, count, ending = ""]]) => [
        key,
        text.repeat(count) + ending,
      ]),
    );
    assert.deepEqual(await framesAfterHold(t, name, kind, payload), [
      stored ? payload : { earlier: true },
    ]);
  });
}

test("replay-feed decides a held frame from the text it recorded", async (t) => {
  const posts = [];
  const { feed, clock } = await heldFeed(t, "recorded", async (_url, init) => {
    posts.push(JSON.parse(init.body).events.map(({ payload }) => payload));
    return {
      status: posts.length === 1 ? 429 : 204,
      headers: { get: () => "30" },
    };
  });
  feed.recordReplay("transcript", { text: "line" });
  await feed.flushReplay();
  feed.recordReplay("editor", { code: "earlier" });
  const payload = { code: "newest" };
  feed.recordReplay("editor", payload);
  // The server would refuse this one, but it was never recorded.
  payload.code = "\u0001".repeat(11_000);
  const long = { text: "x".repeat(65_000) };
  feed.recordReplay("transcript", long);
  feed.recordReplay("transcript", long);
  for (const wait of [30_000, 1_000, 1_000]) {
    clock.tick(wait);
    await new Promise(setImmediate);
  }
  assert.equal(clock.waiting(), 0);
  assert.deepEqual(posts.slice(1).flat(), [
    { text: "line" },
    { code: "newest" },
    long,
    long,
  ]);
});

test("replay-feed serializes a frame again only when compaction first needs it", async (t) => {
  await t.test("never without a 429", async (t) => {
    const { feed } = await heldFeed(t, "serialized-sent", async () => ({
      status: 204,
    }));
    const { mock } = t.mock.method(JSON, "stringify");
    for (const n of [1, 2, 3]) {
      feed.recordReplay("editor", { n });
      feed.recordReplay("stage", { n });
    }
    await feed.flushReplay();
    assert.equal(mock.callCount(), 6);
  });
  await t.test("once however often a held queue compacts", async (t) => {
    const { feed } = await heldFeed(t, "serialized-held", async () => ({
      status: 429,
      headers: { get: () => "30" },
    }));
    feed.recordReplay("transcript", {});
    await feed.flushReplay();
    const { mock } = t.mock.method(JSON, "stringify");
    feed.recordReplay("editor", { code: "x".repeat(40_000) });
    assert.equal(mock.callCount(), 1, "one post needs no decision");
    // Each of these compacts, and the edit stays queued through all of them.
    for (let n = 0; n < 5; n += 1)
      feed.recordReplay("stage", { title: "y".repeat(30_000) });
    assert.equal(mock.callCount(), 12);
  });
});

test("replay-feed drops an edit queued before the hold when another kind crosses the limit", async (t) => {
  const posts = [];
  const { feed, clock } = await heldFeed(
    t,
    "before-hold",
    async (_url, init) => {
      posts.push(JSON.parse(init.body).events.map(({ payload }) => payload));
      return {
        status: posts.length === 1 ? 429 : 204,
        headers: { get: () => "30" },
      };
    },
  );
  feed.recordReplay("editor", { code: "1" });
  feed.recordReplay("editor", { code: "2" });
  await feed.flushReplay();
  const lines = Array.from({ length: 31 }, (_, n) => ({ n }));
  for (const line of lines) feed.recordReplay("transcript", line);
  clock.tick(30_000);
  await new Promise(setImmediate);
  assert.deepEqual(posts[1], [{ code: "2" }, ...lines]);
});

test("replay-feed keeps every held line and scans them again only after another restate", async (t) => {
  const posts = [];
  const { feed, clock } = await heldFeed(
    t,
    "held-scans",
    async (_url, init) => {
      posts.push(JSON.parse(init.body).events.map(({ payload }) => payload));
      return {
        status: posts.length === 1 ? 429 : 204,
        headers: { get: () => "30" },
      };
    },
  );
  feed.recordReplay("editor", { code: "1" });
  await feed.flushReplay();
  const lines = Array.from({ length: 200 }, (_, n) => ({ n }));
  // A scan may look up the kind of every queued event.
  const { mock } = t.mock.method(Set.prototype, "has");
  for (const line of lines) feed.recordReplay("transcript", line);
  const lookups = mock.callCount();
  mock.restore();
  assert.ok(lookups < 3 * lines.length, `${lookups} lookups`);
  feed.recordReplay("editor", { code: "2" });
  // 201 events, 32 to a post.
  for (const wait of [30_000, ...Array(6).fill(1_000)]) {
    clock.tick(wait);
    await new Promise(setImmediate);
  }
  assert.equal(clock.waiting(), 0);
  assert.deepEqual(posts[1], lines.slice(0, 32), "the first edit is gone");
  assert.deepEqual(posts.slice(1).flat(), [...lines, { code: "2" }]);
});

test("replay-feed stores every line and the newest edit when an edit ends in a lone surrogate", async (t) => {
  const line = (n) => ["transcript", { n }];
  const edit = (code) => ["editor", { code }];
  const lines = Array.from({ length: 30 }, (_, n) => line(n));
  for (const { name, refused, held, stored } of [
    {
      name: "compaction makes room for it",
      refused: line(0),
      held: [
        edit("a".repeat(40_000)),
        line(1),
        edit("b".repeat(40_000)),
        edit("new\ud83d"),
      ],
      stored: [line(0), line(1), edit("b".repeat(40_000)), edit("new\ufffd")],
    },
    {
      name: "it is the 33rd event",
      refused: edit("1"),
      held: [edit("2"), ...lines, edit("new\ud83d")],
      stored: [...lines, edit("new\ufffd")],
    },
  ]) {
    await t.test(name, async (t) => {
      const accepted = [];
      let posts = 0;
      const { feed, clock } = await heldFeed(t, name, async (_url, init) => {
        posts += 1;
        if (posts === 1) return { status: 429, headers: { get: () => "30" } };
        // JSON.stringify escapes only a surrogate with no partner, and the
        // server's parser refuses the whole body for one.
        if (/\\ud[89a-f]/i.test(init.body)) return { status: 400 };
        accepted.push(...JSON.parse(init.body).events);
        return { status: 204 };
      });
      feed.recordReplay(...refused);
      await feed.flushReplay();
      for (const event of held) feed.recordReplay(...event);
      clock.tick(30_000);
      await new Promise(setImmediate);
      assert.equal(clock.waiting(), 0);
      assert.deepEqual(
        accepted.map(({ kind, payload }) => [kind, payload]),
        stored,
      );
    });
  }
});

test("replay-feed replaces a lone surrogate in any string of any kind and keeps a pair", async (t) => {
  const events = [];
  const { feed } = await heldFeed(t, "any-kind", async (_url, init) => {
    events.push(...JSON.parse(init.body).events);
    return { status: 204 };
  });
  const payload = (high, low) => ({
    text: `${high}a${low}\ud83d\ude00`,
    ops: [{ op: "text", text: high, x: 1 }],
  });
  const kinds = [
    "transcript",
    "tests",
    "board",
    "avatar",
    "lifecycle",
    "stage",
    "editor",
  ];
  for (const kind of kinds)
    feed.recordReplay(kind, payload("\ud83d", "\ude00"));
  await feed.flushReplay();
  assert.deepEqual(
    events.map(({ kind, payload }) => [kind, payload]),
    kinds.map((kind) => [kind, payload("\ufffd", "\ufffd")]),
  );
});

test("replay-feed measures a lone surrogate as the character that replaces it", async (t) => {
  // Six bytes for each control character and three for U+FFFD. The escape of
  // the lone surrogate would take six.
  const frame = (tail) => ({ code: "\u0001".repeat(10_917), language: tail });
  const limit = 64 * 1024;
  for (const [over, language] of [
    [0, "x".repeat(6)],
    [1, "x".repeat(7)],
  ]) {
    await t.test(`${over} over the event limit`, async (t) => {
      const sent = frame(`${language}\ufffd`);
      assert.equal(Buffer.byteLength(JSON.stringify(sent)), limit + over);
      assert.deepEqual(
        await framesAfterHold(
          t,
          `surrogate-size-${over}`,
          "editor",
          frame(`${language}\ud83d`),
        ),
        [over ? { earlier: true } : sent],
      );
    });
  }
});

test("replay-feed keeps every held frame that still fits one post", async (t) => {
  const limit = 64 * 1024;
  for (const over of [0, 1]) {
    await t.test(`${over} over one post`, async (t) => {
      const bodies = [];
      const { feed, clock } = await heldFeed(
        t,
        `held-fits-${over}`,
        async (_url, init) => {
          bodies.push(init.body);
          return {
            status: bodies.length === 1 ? 429 : 204,
            headers: { get: () => "30" },
          };
        },
      );
      // The empty edit measures one envelope and the framing around it.
      feed.recordReplay("editor", { code: "" });
      await feed.flushReplay();
      const framing = '{"events":[]}'.length;
      const envelope = Buffer.byteLength(bodies[0]) - framing;
      const size = limit - framing - 3 * envelope - 2 - 1 + over;
      const first = { code: "x".repeat(size) };
      const second = { code: "y" };
      feed.recordReplay("editor", first);
      feed.recordReplay("editor", second);
      clock.tick(30_000);
      await new Promise(setImmediate);
      assert.deepEqual(
        JSON.parse(bodies[1]).events.map(({ payload }) => payload),
        over ? [second] : [{ code: "" }, first, second],
      );
      if (!over) assert.equal(Buffer.byteLength(bodies[1]), limit);
    });
  }
});

test("replay-feed measures a held queue again after compacting it", async (t) => {
  const posts = [];
  const { feed, clock } = await heldFeed(
    t,
    "held-recount",
    async (_url, init) => {
      posts.push(JSON.parse(init.body).events.map(({ payload }) => payload));
      return {
        status: posts.length === 1 ? 429 : 204,
        headers: { get: () => "30" },
      };
    },
  );
  feed.recordReplay("transcript", {});
  await feed.flushReplay();
  const newest = { code: "y".repeat(40_000) };
  feed.recordReplay("editor", { code: "x".repeat(40_000) });
  feed.recordReplay("editor", newest);
  // The dropped edit gave its bytes back, so both headings fit beside this one.
  feed.recordReplay("stage", { title: "1" });
  feed.recordReplay("stage", { title: "2" });
  clock.tick(30_000);
  await new Promise(setImmediate);
  assert.deepEqual(posts[1], [{}, newest, { title: "1" }, { title: "2" }]);
});

test("replay-feed compacts outside a hold only for an end that needs the room", async (t) => {
  for (const [tag, size, end] of [
    ["large-without-end", 40_000, []],
    ["small-with-end", 1, [{ state: "ended" }]],
  ]) {
    await t.test(tag, async (t) => {
      const posts = [];
      let answer;
      const { feed } = await heldFeed(t, tag, async (_url, init) => {
        posts.push(
          ...JSON.parse(init.body).events.map(({ payload }) => payload),
        );
        if (posts.length === 1) await new Promise((done) => (answer = done));
        return { status: 204, headers: { get: () => null } };
      });
      feed.recordReplay("transcript", {});
      const sending = feed.flushReplay();
      await new Promise(setImmediate);
      // Queued behind the post in flight.
      const edits = ["x", "y"].map((letter) => ({ code: letter.repeat(size) }));
      for (const edit of edits) feed.recordReplay("editor", edit);
      for (const state of end) feed.recordReplay("lifecycle", state);
      answer();
      await sending;
      await feed.flushReplay();
      await feed.flushReplay();
      assert.deepEqual(posts, [{}, ...edits, ...end], tag);
    });
  }
});

for (const count of [32, 33]) {
  test(`replay-feed restores a refused batch to ${count} events`, async (t) => {
    const posts = [];
    const lines = Array.from({ length: count - 4 }, (_, n) => ({ n }));
    const { feed, clock } = await heldFeed(
      t,
      `put-back-${count}`,
      async (_url, init) => {
        posts.push(JSON.parse(init.body).events);
        if (posts.length === 1) {
          // Only put-back can cross the count limit. Nothing arrives after it.
          for (const line of lines) feed.recordReplay("transcript", line);
          feed.recordReplay("stage", { title: "new" });
          feed.recordReplay("editor", { code: "new" });
          return { status: 429, headers: { get: () => "30" } };
        }
        return { status: 204 };
      },
    );
    feed.recordReplay("stage", { title: "old" });
    feed.recordReplay("editor", { code: "old" });
    await feed.flushReplay();
    clock.tick(30_000);
    await new Promise(setImmediate);
    assert.deepEqual(
      posts[1].map(({ payload }) => payload),
      [
        ...(count === 32 ? [{ title: "old" }, { code: "old" }] : []),
        ...lines,
        { title: "new" },
        { code: "new" },
      ],
    );
    assert.equal(clock.waiting(), 0);
  });
}

for (const over of [0, 1, 4_096]) {
  test(`replay-feed restores a refused batch, bytes over one post: ${over}`, async (t) => {
    const limit = 64 * 1024;
    const bodies = [];
    const edit = (letter, bytes) => ({ code: letter.repeat(bytes) });
    const envelope = Buffer.byteLength(
      JSON.stringify({ v: 1, kind: "editor", at: 0, payload: edit("", 0) }),
    );
    const text = limit + over - '{"events":[,]}'.length - 2 * envelope;
    const older = edit("x", Math.floor(text / 2));
    const newer = edit("y", Math.ceil(text / 2));
    const { feed, clock } = await heldFeed(
      t,
      `put-back-bytes-${over}`,
      async (_url, init) => {
        bodies.push(init.body);
        if (bodies.length > 1) return { status: 204 };
        // Only put-back can cross the byte limit. Nothing arrives after it.
        feed.recordReplay("editor", newer);
        return { status: 429, headers: { get: () => "30" } };
      },
    );
    feed.recordReplay("editor", older);
    await feed.flushReplay();
    clock.tick(30_000);
    await new Promise(setImmediate);
    assert.deepEqual(
      JSON.parse(bodies[1]).events.map(({ payload }) => payload),
      over ? [newer] : [older, newer],
    );
    if (!over) assert.equal(Buffer.byteLength(bodies[1]), limit);
    assert.equal(clock.waiting(), 0);
  });
}

test("replay-feed keeps a batch alive past the page unless it is over the keepalive budget", async () => {
  const feed = await import("../../web/replay-feed.js?keepalive");
  const posts = [];
  globalThis.fetch = async (_url, init) => {
    posts.push({
      events: JSON.parse(init.body).events.length,
      keepalive: init.keepalive,
    });
    return { status: 204, headers: { get: () => null } };
  };
  try {
    startFeed(feed);
    feed.recordReplay("lifecycle", { state: "ended", reason: "time_up" });
    await feed.flushReplay();
    feed.recordReplay("code", { text: "é".repeat(40_000) });
    await feed.flushReplay();
    assert.deepEqual(posts, [
      { events: 1, keepalive: true },
      { events: 1, keepalive: false },
    ]);
  } finally {
    feed.closeReplay();
    globalThis.fetch = real.fetch;
  }
});

test("replay-feed compacts superseded restates so the interview's end fits one keepalive post", async () => {
  const feed = await import("../../web/replay-feed.js?compaction");
  const posts = [];
  globalThis.fetch = async (_url, init) => {
    posts.push({
      keepalive: init.keepalive,
      bytes: new TextEncoder().encode(init.body).length,
      events: JSON.parse(init.body).events,
    });
    return { status: 204, headers: { get: () => null } };
  };
  try {
    startFeed(feed);
    // The queue an interview ends on: three editor snapshots of a large buffer,
    // two stage restatements, and the evidence between them.
    feed.recordReplay("editor", { text: "a".repeat(30_000) });
    feed.recordReplay("transcript", { text: "how would you start?" });
    feed.recordReplay("stage", { title: "superseded" });
    feed.recordReplay("editor", { text: "b".repeat(30_000) });
    feed.recordReplay("tests", { passed: 3, failed: 1 });
    feed.recordReplay("stage", { title: "newest" });
    feed.recordReplay("editor", { text: "c".repeat(30_000) });
    feed.recordReplay("lifecycle", { state: "ended", reason: "time_up" });
    feed.recordReplay("lifecycle", { state: "rounds_final", rounds: 2 });
    await feed.flushReplay();

    assert.equal(
      posts.length,
      1,
      "the end of the interview goes out in one post",
    );
    const [post] = posts;
    assert.equal(
      post.keepalive,
      true,
      "and it is the post that survives the tab closing",
    );
    assert.ok(
      post.bytes <= 64 * 1024,
      `the body is ${post.bytes} bytes, over the keepalive budget`,
    );
    assert.deepEqual(
      post.events.map((event) => event.kind),
      ["transcript", "tests", "stage", "editor", "lifecycle", "lifecycle"],
      "only the superseded editor and stage frames are gone, and the order is the candidate's",
    );
    assert.equal(
      post.events.at(3).payload.text,
      "c".repeat(30_000),
      "the editor frame kept is the newest",
    );
    assert.equal(
      post.events.at(2).payload.title,
      "newest",
      "and so is the stage frame",
    );
    assert.deepEqual(
      post.events
        .filter((event) => event.kind === "lifecycle")
        .map((event) => event.payload.state),
      ["ended", "rounds_final"],
      "the lifecycle events are present and in order",
    );
  } finally {
    feed.closeReplay();
    globalThis.fetch = real.fetch;
  }
});

test("replay-feed splits an oversized queue rather than compacting past the restates", async () => {
  const feed = await import("../../web/replay-feed.js?splitting");
  const posts = [];
  globalThis.fetch = async (_url, init) => {
    posts.push({
      keepalive: init.keepalive,
      bytes: new TextEncoder().encode(init.body).length,
      events: JSON.parse(init.body).events,
    });
    return { status: 204, headers: { get: () => null } };
  };
  try {
    startFeed(feed);
    // Four transcript lines of twenty kilobytes each: nothing here is
    // superseded by anything, so the only answer is more posts.
    for (let line = 0; line < 4; line += 1) {
      feed.recordReplay("transcript", { text: `${line}`.repeat(20_000) });
    }
    await feed.flushReplay();
    await feed.flushReplay();

    assert.ok(
      posts.length > 1,
      "a queue over the budget is more than one post",
    );
    for (const post of posts) {
      assert.equal(
        post.keepalive,
        true,
        "and every one of them can survive the page",
      );
      assert.ok(
        post.bytes <= 64 * 1024,
        `a body of ${post.bytes} bytes is over the keepalive budget`,
      );
    }
    assert.deepEqual(
      posts
        .flatMap((post) => post.events)
        .map((event) => event.payload.text.at(0)),
      ["0", "1", "2", "3"],
      "every line is delivered, in order",
    );
  } finally {
    feed.closeReplay();
    globalThis.fetch = real.fetch;
  }
});

test("replay-feed sends an event larger than the budget on its own rather than stalling", async () => {
  const feed = await import("../../web/replay-feed.js?oversize");
  const posts = [];
  globalThis.fetch = async (_url, init) => {
    posts.push({
      keepalive: init.keepalive,
      kinds: JSON.parse(init.body).events.map((event) => event.kind),
    });
    return { status: 204, headers: { get: () => null } };
  };
  try {
    startFeed(feed);
    // Eighty kilobytes in one event: over the keepalive budget on its own, and
    // under the server's own body limit, so it is the batch or there is none.
    feed.recordReplay("editor", { text: "é".repeat(40_000) });
    feed.recordReplay("transcript", { text: "that is my final answer" });
    feed.recordReplay("lifecycle", { state: "ended", reason: "time_up" });
    await feed.flushReplay();
    await feed.flushReplay();

    assert.deepEqual(
      posts,
      [
        { keepalive: false, kinds: ["editor"] },
        { keepalive: true, kinds: ["transcript", "lifecycle"] },
      ],
      "the oversized event goes alone and unflagged, and what queued behind it follows in order",
    );
  } finally {
    feed.closeReplay();
    globalThis.fetch = real.fetch;
  }
});

test("replay-feed keeps a batch of exactly the keepalive budget in one post", async () => {
  // The separators are one fewer than the events. Counted per event instead,
  // a body of exactly the budget reads as one byte over it and is split, and
  // the second post is the one that waits on the first and dies with the page.
  const clock = fakeClock();
  const feed = await import("../../web/replay-feed.js?boundary");
  const posts = [];
  globalThis.fetch = async (_url, init) => {
    posts.push({
      bytes: new TextEncoder().encode(init.body).length,
      keepalive: init.keepalive,
    });
    return { status: 204, headers: { get: () => null } };
  };
  try {
    startFeed(feed);
    const encoded = (value) =>
      new TextEncoder().encode(JSON.stringify(value)).length;
    // The envelope and the event, as the queue writes them: the fake clock
    // holds `at` at 0, so the only length left to choose is the text's.
    const envelope = encoded({ events: [] });
    const event = (text) => ({
      v: 1,
      kind: "transcript",
      at: 0,
      payload: { text },
    });
    const budget = 64 * 1024;
    const text = "x".repeat(
      budget - envelope - 1 - encoded(event("")) - encoded(event("")),
    );

    feed.recordReplay("transcript", { text: "" });
    feed.recordReplay("transcript", { text });
    await feed.flushReplay();

    assert.deepEqual(
      posts,
      [{ bytes: budget, keepalive: true }],
      "one post, of exactly the budget, and one the page closing cannot cancel",
    );
  } finally {
    feed.closeReplay();
    clock.restore();
    globalThis.fetch = real.fetch;
  }
});

test("a batch the server never answers does not stop the feed", async (t) => {
  // Flushes are chained, so every later batch waits behind this one.
  const feed = await import("../../web/replay-feed.js?stalled");
  const stall = stallFetch(t);
  const posts = [];
  const restore = failFetchWith((_url, init) => {
    posts.push(JSON.parse(init.body).events.map(({ payload }) => payload.text));
    return posts.length === 1
      ? stall.untilAborted(init.signal)
      : Promise.resolve({ status: 204, headers: { get: () => null } });
  });
  t.after(() => {
    feed.closeReplay();
    restore();
  });
  startFeed(feed);
  feed.recordReplay("transcript", { text: "stalled" });
  void feed.flushReplay();
  await new Promise(setImmediate);
  feed.recordReplay("transcript", { text: "next" });
  const second = feed.flushReplay();
  stall.expire();
  await second;
  assert.deepEqual(posts, [["stalled"], ["next"]], "dropped, not sent twice");
});

test("a refusal that lands after the feed closed keeps nothing to send again", async (t) => {
  const clock = fakeClock();
  const feed = await import("../../web/replay-feed.js?closed-in-flight");
  let refuse;
  const restore = failFetchWith(
    () =>
      new Promise((resolve) => {
        refuse = () => resolve({ status: 429, headers: { get: () => "30" } });
      }),
  );
  t.after(() => {
    restore();
    clock.restore();
  });
  startFeed(feed);
  feed.recordReplay("transcript", { text: "withdrawn" });
  const flushed = feed.flushReplay();
  await new Promise(setImmediate);
  feed.closeReplay();
  refuse();
  await flushed;
  assert.equal(clock.waiting(), 0, "no retry is armed for withdrawn events");
});

test("an event is serialized once, however often its batch is sent", async (t) => {
  const clock = fakeClock();
  const feed = await import("../../web/replay-feed.js?serialized-once");
  const bodies = [];
  const restore = failFetchWith(async (_url, init) => {
    bodies.push(init.body);
    return {
      status: bodies.length < 3 ? 429 : 204,
      headers: { get: () => "30" },
    };
  });
  t.after(() => {
    feed.closeReplay();
    restore();
    clock.restore();
  });
  startFeed(feed);
  let serialized = 0;
  const payload = {
    toJSON() {
      serialized += 1;
      return { text: "é" };
    },
  };
  feed.recordReplay("transcript", payload);
  await feed.flushReplay();
  for (let attempt = 0; attempt < 2; attempt += 1) {
    clock.tick(30_000);
    await new Promise(setImmediate);
  }
  assert.equal(bodies.length, 3);
  assert.deepEqual(new Set(bodies).size, 1, "the same bytes each time");
  assert.deepEqual(JSON.parse(bodies[0]), {
    events: [{ v: 1, kind: "transcript", at: 0, payload: { text: "é" } }],
  });
  assert.equal(serialized, 1);
});

test("no replay-feed test leaves a fake clock, timer or fetch behind", () => {
  assertNothingFake();
});
