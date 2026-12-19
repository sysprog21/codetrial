import assert from "node:assert/strict";
import { test } from "node:test";
import { fetchJsonWithin } from "../../web/request-json.js";
import { deadline } from "./source.js";

test("a caller-specified deadline covers the JSON body", async (t) => {
  const { timeout, expire } = deadline(t, 25);
  t.mock.method(globalThis, "fetch", async (_url, { signal }) => ({
    ok: true,
    status: 200,
    json: async () => expire(signal),
  }));
  await assert.rejects(fetchJsonWithin("/example.json", 25), {
    name: "TimeoutError",
  });
  assert.equal(timeout.mock.callCount(), 1);
});
