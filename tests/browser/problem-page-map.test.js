import { test } from "node:test";
import assert from "node:assert/strict";
import { failFetchWith } from "./source.js";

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

test("problem loading retries once when a response body times out", async (t) => {
  const problem = { id: "example" };
  for (const recover of [true, false]) {
    let attempts = 0;
    let controller;
    const restore = failFetchWith(async (_url, { signal }) => {
      attempts += 1;
      if (recover && attempts === 2) {
        return Response.json(problem);
      }
      return {
        ok: true,
        json: () =>
          new Promise((_, reject) => {
            signal.addEventListener("abort", () => reject(signal.reason), {
              once: true,
            });
            controller.abort(
              new DOMException("Deadline reached", "TimeoutError"),
            );
          }),
      };
    });
    const timeout = t.mock.method(AbortSignal, "timeout", (ms) => {
      assert.equal(ms, 10_000);
      controller = new AbortController();
      return controller.signal;
    });
    try {
      const { loadProblem } = await import("../../web/problem-data.js");
      if (recover) {
        assert.deepEqual(await loadProblem("example"), problem);
      } else {
        await assert.rejects(loadProblem("example"), /Deadline reached/);
      }
      assert.equal(attempts, 2);
      assert.equal(timeout.mock.callCount(), 2);
    } finally {
      timeout.mock.restore();
      restore();
    }
  }
});

test("a complete malformed problem body is reported without a retry", async () => {
  let attempts = 0;
  const restore = failFetchWith(async () => {
    attempts += 1;
    return new Response('{"id":');
  });
  try {
    const { loadProblem } = await import("../../web/problem-data.js");
    await assert.rejects(loadProblem("example"), SyntaxError);
    assert.equal(attempts, 1);
  } finally {
    restore();
  }
});

test("problem loading retries once when response headers time out", async (t) => {
  let attempts = 0;
  let controller;
  const timeout = t.mock.method(AbortSignal, "timeout", (ms) => {
    assert.equal(ms, 10_000);
    controller = new AbortController();
    return controller.signal;
  });
  const restore = failFetchWith(async (_url, { signal }) => {
    attempts += 1;
    controller.abort(new DOMException("Deadline reached", "TimeoutError"));
    signal.throwIfAborted();
  });
  try {
    const { loadProblem } = await import("../../web/problem-data.js");
    await assert.rejects(loadProblem("example"), /Deadline reached/);
    assert.equal(attempts, 2);
    assert.equal(timeout.mock.callCount(), 2);
  } finally {
    timeout.mock.restore();
    restore();
  }
});

test("problem loading retries after an interrupted response body", async () => {
  const problem = { id: "example" };
  let attempts = 0;
  const restore = failFetchWith(async () => {
    attempts += 1;
    if (attempts === 2) return Response.json(problem);
    return {
      ok: true,
      json: async () => {
        throw new TypeError("Connection terminated");
      },
    };
  });
  try {
    const { loadProblem } = await import("../../web/problem-data.js");
    assert.deepEqual(await loadProblem("example"), problem);
    assert.equal(attempts, 2);
  } finally {
    restore();
  }
});
