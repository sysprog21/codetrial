import { test } from "node:test";
import assert from "node:assert/strict";
import { deadline, failFetchWith } from "./source.js";

test("a page-map timeout does not cancel another caller's lookup or its cache", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const response = Promise.withResolvers();
  let requests = 0;
  const restore = failFetchWith(() => {
    requests += 1;
    return response.promise;
  });
  try {
    const { loadPageMap, loadPageMapWithin } =
      await import("../../web/problem-data.js?independent-deadlines");
    const short = loadPageMapWithin(5);
    const long = loadPageMapWithin(50);
    const shared = loadPageMap();
    let longFinished = false;
    void long.then(() => {
      longFinished = true;
    });
    t.mock.timers.tick(5);
    assert.equal(await short, null);
    assert.equal(longFinished, false);
    const pages = { "two-sum": { page: "chargeback-pair-match" } };
    response.resolve({ ok: true, status: 200, json: async () => pages });
    assert.equal(await long, pages);
    assert.equal(await shared, pages);
    t.mock.timers.tick(50);
    assert.equal(await loadPageMapWithin(5), pages);
    assert.equal(requests, 1);
  } finally {
    restore();
  }
});

const problem = { id: "example" };
const serveProblem = () => Response.json(problem);
const stallHeaders = (signal, expire) => expire(signal);
const stallBody = (signal, expire) => ({
  ok: true,
  json: async () => expire(signal),
});
const interruptBody = () => ({
  ok: true,
  json: async () => {
    throw new TypeError("Connection terminated");
  },
});
const malformedBody = () => new Response('{"id":');

for (const [name, first, second, rejection] of [
  ["recovers after a header timeout", stallHeaders, serveProblem],
  [
    "fails after two header timeouts",
    stallHeaders,
    stallHeaders,
    /Deadline reached/,
  ],
  ["recovers after a body timeout", stallBody, serveProblem],
  ["fails after two body timeouts", stallBody, stallBody, /Deadline reached/],
  ["recovers after an interrupted body", interruptBody, serveProblem],
  [
    "fails after two interrupted bodies",
    interruptBody,
    interruptBody,
    /Connection terminated/,
  ],
  [
    "reports a malformed body without retrying",
    malformedBody,
    null,
    SyntaxError,
  ],
]) {
  test(`problem loading ${name}`, async (t) => {
    const { timeout, expire } = deadline(t);
    const responses = second ? [first, second] : [first];
    let attempts = 0;
    const restore = failFetchWith(async (_url, { signal }) => {
      const respond = responses[attempts++];
      assert.ok(respond, "unexpected request");
      return respond(signal, expire);
    });
    try {
      const { loadProblem } = await import("../../web/problem-data.js");
      const result = loadProblem("example");
      if (rejection instanceof RegExp) {
        await assert.rejects(result, (error) => {
          assert.match(error.message, rejection);
          assert.match(error.cause.message, rejection);
          return true;
        });
      } else if (rejection) {
        await assert.rejects(result, rejection);
      } else {
        assert.deepEqual(await result, problem);
      }
      assert.equal(attempts, responses.length);
      assert.equal(timeout.mock.callCount(), responses.length);
    } finally {
      restore();
    }
  });
}

test("an old link retries each timed-out lookup independently", async (t) => {
  const { timeout, expire } = deadline(t);
  const lookups = [
    ["/problems/two-sum.json", () => new Response(null, { status: 404 })],
    [
      "/problem-pages.json",
      () => Response.json({ "two-sum": { page: "chargeback-pair-match" } }),
    ],
    ["/problems/chargeback-pair-match.json", serveProblem],
  ];
  const pending = lookups.flatMap(([url, respond]) => [
    [url, stallHeaders],
    [url, respond],
  ]);
  const restore = failFetchWith(async (url, { signal }) => {
    const next = pending.shift();
    assert.ok(next, "unexpected request");
    const [expectedUrl, respond] = next;
    assert.equal(url, expectedUrl);
    return respond(signal, expire);
  });
  try {
    const { loadProblem } = await import("../../web/problem-data.js?old-link");
    assert.deepEqual(await loadProblem("two-sum"), problem);
    assert.equal(pending.length, 0);
    assert.equal(timeout.mock.callCount(), 6);
  } finally {
    restore();
  }
});

test("concurrent judge timeouts share retries and clear the cache", async (t) => {
  const { timeout, expire } = deadline(t);
  const judge = { cases: [] };
  const fetch = t.mock.method(globalThis, "fetch", async (url, { signal }) => {
    assert.equal(url, "/judges/example.json");
    if (timeout.mock.callCount() <= 2) return stallBody(signal, expire);
    return Response.json(judge);
  });
  const { loadJudge } =
    await import("../../web/problem-data.js?judge-deadline");
  const first = loadJudge("example");
  const second = loadJudge("example");
  const timedOut = (error) => {
    assert.equal(error.cause?.name, "TimeoutError");
    return true;
  };
  await Promise.all([
    assert.rejects(first, timedOut),
    assert.rejects(second, timedOut),
  ]);
  assert.equal(fetch.mock.callCount(), 2);
  assert.equal(timeout.mock.callCount(), 2);

  const recovered = await loadJudge("example");
  assert.deepEqual(recovered, judge);
  assert.equal(await loadJudge("example"), recovered);
  assert.equal(fetch.mock.callCount(), 3);
  assert.equal(timeout.mock.callCount(), 3);
});
