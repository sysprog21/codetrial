import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import * as models from "../../web/avatar/model.js";
import { AVATAR_PIN, avatarDownloadFailure } from "./avatar-fixture.js";

const first = models.SUPPORTED_MODELS[0].id;
const second = models.SUPPORTED_MODELS[1].id;
const turn = () => new Promise((resolve) => setImmediate(resolve));

const NETWORK_FAILURE = await avatarDownloadFailure(async () => {
  throw new TypeError("Network unavailable");
});

function fixture() {
  const requests = [];
  const rendered = [];
  const warmed = [];
  const model = { dispose() {} };
  const preload = models.createModelPreload({
    warmRenderer() {
      warmed.push(true);
      return Promise.resolve();
    },
    loadBytes(signal, id) {
      const { promise, resolve, reject } = Promise.withResolvers();
      requests.push({ signal, id, resolve, reject });
      return promise;
    },
    async render(mount, signal, bytes) {
      rendered.push({ mount, signal, bytes });
      return model;
    },
  });
  async function start(mount, signal, id) {
    const bytes = await preload.prepare(signal, id);
    return preload.load(mount, signal, id, bytes);
  }
  return { preload, start, requests, rendered, warmed, model };
}

test("preflight fetches bytes without constructing a renderer", async () => {
  const f = fixture();
  f.preload.select(first);
  await turn();
  assert.deepEqual(
    f.requests.map((r) => r.id),
    [first],
  );
  assert.deepEqual(f.rendered, []);
  assert.equal(f.warmed.length, 1, "renderer import starts alongside bytes");
  f.preload.select(first);
  assert.equal(
    f.requests.length,
    1,
    "selecting the same pending model shares its request",
  );
  assert.equal(f.warmed.length, 1, "the same pending selection is shared");
  f.requests[0].resolve(new ArrayBuffer(1));
});

test("preflight observes a renderer import rejection without losing its byte selection", async () => {
  const preload = models.createModelPreload({
    warmRenderer: async () => {
      throw new Error("renderer unavailable");
    },
    loadBytes: async () => new ArrayBuffer(1),
  });
  preload.select(first);
  await turn();
  assert.equal((await preload.prepare(undefined, first)).byteLength, 1);
});

test("preview retains a transient failure for one recovery at Start", async () => {
  const f = fixture();
  f.preload.select(first);
  await turn();
  f.requests[0].reject(NETWORK_FAILURE);
  await assert.rejects(f.preload.preview(undefined, first));
  assert.equal(
    f.requests.length,
    1,
    "preflight must not spend the Start recovery",
  );
  const recovered = f.preload.prepare(undefined, first);
  await turn();
  assert.equal(f.requests.length, 2);
  f.requests[1].resolve(new ArrayBuffer(2));
  assert.equal((await recovered).byteLength, 2);
});

test(
  "a parsed preview releases its bytes while retaining the selected ID",
  { timeout: 5000 },
  async () => {
    const f = fixture();
    f.preload.select(first);
    await turn();
    f.requests[0].resolve(new ArrayBuffer(2));
    const bytes = await f.preload.preview(undefined, first);
    await f.preload.load({}, undefined, first, bytes);
    f.preload.select(first);
    assert.equal(f.requests.length, 1);
    const next = f.preload.prepare(undefined, first);
    await turn();
    assert.equal(
      f.requests.length,
      2,
      "the parsed bytes are no longer retained",
    );
    const failed = assert.rejects(next);
    f.requests[1].reject(NETWORK_FAILURE);
    await failed;
    assert.equal(
      f.requests.length,
      2,
      "consumed bytes must not grant another recovery",
    );
  },
);

test("an abandoned render cannot release a newer selection's bytes", async () => {
  let rendering;
  const requests = [];
  const preload = models.createModelPreload({
    warmRenderer: async () => {},
    loadBytes: async (_signal, id) => {
      requests.push(id);
      return new ArrayBuffer(1);
    },
    render() {
      rendering = Promise.withResolvers();
      return rendering.promise;
    },
  });
  preload.select(first);
  const old = await preload.preview(undefined, first);
  const loading = preload.load({}, undefined, first, old);
  await turn();
  preload.select(second);
  await turn();
  preload.select(first);
  const latest = await preload.preview(undefined, first);
  rendering.resolve({ dispose() {} });
  await loading;
  assert.equal(await preload.preview(undefined, first), latest);
  assert.deepEqual(requests, [first, second, first]);
});

test(
  "a render that starts late releases only its own selection's bytes",
  { timeout: 5000 },
  async () => {
    const f = fixture();
    f.preload.select(first);
    await turn();
    f.requests[0].resolve(new ArrayBuffer(1));
    const old = await f.preload.preview(undefined, first);
    for (const id of [second, first]) {
      f.preload.select(id);
      await turn();
      const bytes = new ArrayBuffer(2);
      f.requests.at(-1).resolve(bytes);
      const requested = f.requests.length;
      await f.preload.load({}, undefined, first, old);
      assert.equal(await f.preload.preview(undefined, id), bytes);
      assert.equal(f.requests.length, requested, `${id} keeps its download`);
    }
  },
);

test("rendering prepared bytes does not download or prepare them twice", async () => {
  const f = fixture();
  f.preload.select(first);
  await turn();
  const bytes = new ArrayBuffer(3);
  f.requests[0].resolve(bytes);
  const prepared = await f.preload.prepare(undefined, first);
  assert.equal(await f.preload.load({}, undefined, first, prepared), f.model);
  assert.equal(f.requests.length, 1);
  assert.equal(f.rendered[0].bytes, bytes);
  await assert.rejects(
    f.preload.load({}, undefined, "unknown", prepared),
    /unsupported avatar/,
  );
});

for (const ready of [false, true]) {
  test(`Start reuses ${ready ? "completed" : "pending"} bytes without a cache round-trip`, async () => {
    const f = fixture();
    const bytes = new ArrayBuffer(3);
    f.preload.select(first);
    await turn();
    if (ready) {
      f.requests[0].resolve(bytes);
      await turn();
    }
    const mount = {};
    const signal = new AbortController().signal;
    const loaded = f.start(mount, signal, first);
    await turn();
    assert.equal(f.requests.length, 1, "Start must not open a second download");
    if (!ready) {
      assert.deepEqual(f.rendered, []);
      f.requests[0].resolve(bytes);
    }
    assert.equal(await loaded, f.model);
    assert.equal(f.requests.length, 1);
    assert.deepEqual(f.rendered, [{ mount, signal, bytes }]);
  });
}

test("switching cancels old bytes and a late result cannot replace the selection", async () => {
  const f = fixture();
  f.preload.select(first);
  await turn();
  const abandoned = f.start({}, undefined, first);
  const rejected = assert.rejects(abandoned, { name: "AbortError" });
  f.preload.select(second);
  await turn();
  assert.equal(f.requests[0].signal.aborted, true);
  f.requests[0].resolve(new ArrayBuffer(1));
  await rejected;
  assert.deepEqual(f.rendered, []);
  const bytes = new ArrayBuffer(2);
  const adopted = f.start({}, undefined, second);
  f.requests[1].resolve(bytes);
  await adopted;
  assert.deepEqual(
    f.rendered.map((r) => r.bytes),
    [bytes],
  );
});

test("stopping the preflight cancels its request", async () => {
  const f = fixture();
  f.preload.select(first);
  await turn();
  f.preload.stop();
  assert.equal(f.requests[0].signal.aborted, true);
  f.requests[0].reject(new DOMException("Left preflight", "AbortError"));
  await turn();
  assert.deepEqual(f.rendered, []);
});

test("hiding a loading avatar cancels the pending prefetch", async () => {
  const f = fixture();
  f.preload.select(first);
  await turn();
  const abort = new AbortController();
  const loaded = f.start({}, abort.signal, first);
  const rejected = assert.rejects(loaded, { name: "AbortError" });
  abort.abort();
  assert.equal(f.requests[0].signal.aborted, true);
  f.requests[0].reject(abort.signal.reason);
  await rejected;
  assert.deepEqual(f.rendered, []);
});

test("Show prepares fresh bytes after a preview download was cancelled", async () => {
  const f = fixture();
  f.preload.select(first);
  await turn();
  const hidden = new AbortController();
  const preview = f.preload.preview(hidden.signal, first);
  const cancelled = assert.rejects(preview, { name: "AbortError" });
  hidden.abort();
  assert.equal(f.requests[0].signal.aborted, true);
  f.requests[0].reject(hidden.signal.reason);
  await cancelled;
  assert.equal(f.requests.length, 1, "Hide must not retry its cancelled load");

  const shown = new AbortController();
  const prepared = f.preload.prepare(shown.signal, first);
  void prepared.catch(() => {});
  await turn();
  assert.equal(f.requests.length, 2, "Show must start a fresh download");
  assert.equal(f.requests[1].signal, shown.signal);
  assert.equal(f.requests[1].id, first);
  const bytes = new ArrayBuffer(2);
  f.requests[1].resolve(bytes);
  assert.equal(await prepared, bytes);
});

test(
  "selecting the same model again replaces its aborted preview download",
  { timeout: 5000 },
  async () => {
    const f = fixture();
    assert.equal(f.preload.select(first), true);
    await turn();
    assert.equal(f.preload.select(first), false, "a live download is shared");
    const abort = new AbortController();
    const preview = f.preload.preview(abort.signal, first);
    const cancelled = assert.rejects(preview, { name: "AbortError" });
    abort.abort();
    await cancelled;

    assert.equal(f.preload.select(first), true);
    await turn();
    assert.deepEqual(
      f.requests.map((r) => r.id),
      [first, first],
    );
    assert.equal(f.requests[1].signal.aborted, false);
    const bytes = new ArrayBuffer(2);
    f.requests[1].resolve(bytes);
    assert.equal(await f.preload.prepare(undefined, first), bytes);
    assert.equal(f.requests.length, 2, "Start reuses the restarted download");
  },
);

test("an aborted Show cannot restart a cancelled preview download", async () => {
  const f = fixture();
  f.preload.select(first);
  await turn();
  const hidden = new AbortController();
  const preview = f.preload.preview(hidden.signal, first);
  const cancelled = assert.rejects(preview, { name: "AbortError" });
  hidden.abort();
  f.requests[0].reject(hidden.signal.reason);
  await cancelled;

  const shown = AbortSignal.abort();
  await assert.rejects(f.preload.prepare(shown, first), { name: "AbortError" });
  await turn();
  assert.equal(f.requests.length, 1);
  assert.deepEqual(f.rendered, []);
});

test("an already cancelled avatar neither downloads nor renders", async () => {
  const f = fixture();
  f.preload.select(first);
  const abort = new AbortController();
  abort.abort();
  await assert.rejects(f.start({}, abort.signal, first), {
    name: "AbortError",
  });
  await turn();
  assert.deepEqual(f.requests, []);
  assert.deepEqual(f.rendered, []);
});

for (const timing of ["before", "after"]) {
  test(`Start recovers when its prefetch fails ${timing} Start`, async () => {
    const f = fixture();
    f.preload.select(first);
    await turn();
    if (timing === "before") {
      f.requests[0].reject(NETWORK_FAILURE);
      await turn();
    }
    const loaded = f.start({}, undefined, first);
    void loaded.catch(() => {});
    if (timing === "after") f.requests[0].reject(NETWORK_FAILURE);
    await turn();
    assert.equal(f.requests.length, 2);
    assert.equal(f.requests[1].id, first);
    const bytes = new ArrayBuffer(2);
    f.requests[1].resolve(bytes);
    assert.equal(await loaded, f.model);
    assert.deepEqual(
      f.rendered.map((entry) => entry.bytes),
      [bytes],
    );
  });
}

for (const [failures, preflightError, requestsAfterStart] of [
  [["short body", "dropped connection"], /could not be fetched/, 3],
  [["dropped connection", "short body"], /sent .* bytes, expected/, 2],
]) {
  test(`Start handles a ${failures.join(" then a ")} during prefetch`, async (t) => {
    const complete = new TextEncoder().encode("verified avatar bytes");
    const pin = {
      ...AVATAR_PIN,
      sha256: createHash("sha256").update(complete).digest("hex"),
      bytes: complete.byteLength,
    };
    let requests = 0;
    t.mock.method(globalThis, "fetch", async () => {
      const failure = failures[requests++];
      if (failure === "dropped connection") throw new TypeError("Network lost");
      return new Response(
        failure === "short body" ? complete.subarray(1) : complete,
      );
    });
    const preload = models.createModelPreload({
      warmRenderer: async () => {},
      loadBytes: (signal) => models.modelBytes(pin, null, undefined, signal),
    });

    preload.select(first);
    await assert.rejects(preload.preview(undefined, first), preflightError);
    assert.equal(requests, 2, "preview uses only its ordinary retry");

    const prepared = preload.prepare(undefined, first);
    if (requestsAfterStart === 3) {
      assert.deepEqual(new Uint8Array(await prepared), complete);
    } else {
      await assert.rejects(prepared, preflightError);
    }
    assert.equal(requests, requestsAfterStart);
  });
}

test("reselecting the same model retains its failed prefetch until Start", async () => {
  const f = fixture();
  f.preload.select(first);
  await turn();
  f.requests[0].reject(NETWORK_FAILURE);
  await turn();
  f.preload.select(first);
  await turn();
  assert.equal(f.requests.length, 1);
  const loaded = f.start({}, undefined, first);
  void loaded.catch(() => {});
  await turn();
  assert.equal(f.requests.length, 2);
  f.requests[1].resolve(new ArrayBuffer(2));
  await loaded;
});

test("a stale rejected prefetch cannot discard the newer selection", async () => {
  const f = fixture();
  f.preload.select(first);
  await turn();
  f.preload.select(second);
  await turn();
  f.requests[0].reject(new Error("late failure from the old selection"));
  await turn();
  const loaded = f.start({}, undefined, second);
  await turn();
  assert.equal(f.requests.length, 2);
  f.requests[1].resolve(new ArrayBuffer(2));
  await loaded;
  assert.equal(f.requests.length, 2);
});

test("a failed recovery does not start a third load", async () => {
  const f = fixture();
  f.preload.select(first);
  await turn();
  const loaded = f.start({}, undefined, first);
  void loaded.catch(() => {});
  f.requests[0].reject(NETWORK_FAILURE);
  await turn();
  assert.equal(f.requests.length, 2);
  const failure = NETWORK_FAILURE;
  const rejected = assert.rejects(loaded, (error) => error === failure);
  f.requests[1].reject(failure);
  await turn();
  assert.equal(f.requests.length, 2);
  await rejected;
  assert.deepEqual(f.rendered, []);
});

test("hiding during recovery cancels the fresh load without another attempt", async () => {
  const f = fixture();
  f.preload.select(first);
  await turn();
  const controller = new AbortController();
  const loaded = f.start({}, controller.signal, first);
  void loaded.catch(() => {});
  f.requests[0].reject(NETWORK_FAILURE);
  await turn();
  assert.equal(f.requests.length, 2);
  assert.equal(f.requests[1].signal.aborted, false);
  const rejected = assert.rejects(loaded, { name: "AbortError" });
  controller.abort();
  assert.equal(f.requests[1].signal.aborted, true);
  f.requests[1].reject(controller.signal.reason);
  await rejected;
  assert.equal(f.requests.length, 2);
  assert.deepEqual(f.rendered, []);
});

for (const [action, leave] of [
  ["switching", (preload) => preload.select(second)],
  ["stopping", (preload) => preload.stop()],
]) {
  test(
    `${action} during recovery cancels the fresh load`,
    { timeout: 5000 },
    async () => {
      const f = fixture();
      f.preload.select(first);
      await turn();
      const prepared = f.preload.prepare(new AbortController().signal, first);
      const rejected = assert.rejects(prepared, { name: "AbortError" });
      f.requests[0].reject(NETWORK_FAILURE);
      await turn();
      assert.equal(f.requests.length, 2);
      assert.equal(f.requests[1].id, first);
      assert.equal(f.requests[1].signal.aborted, false);
      leave(f.preload);
      assert.equal(f.requests[1].signal.aborted, true);
      await rejected;
    },
  );
}

for (const [name, failureFor] of [
  [
    "HTTP 404",
    () =>
      avatarDownloadFailure(async () => new Response(null, { status: 404 })),
  ],
  [
    "HTTP 503",
    () =>
      avatarDownloadFailure(async () => new Response(null, { status: 503 })),
  ],
  [
    "digest mismatch",
    () =>
      avatarDownloadFailure(
        async () => new Response(new Uint8Array(AVATAR_PIN.bytes)),
      ),
  ],
  ["cancellation", async () => new DOMException("Cancelled", "AbortError")],
  [
    "size refusal",
    () =>
      avatarDownloadFailure(
        async () =>
          new Response(null, {
            headers: { "content-length": String(AVATAR_PIN.bytes + 1) },
          }),
      ),
  ],
  ["unknown failure", async () => new Error("unexpected loader failure")],
]) {
  for (const ready of [true, false]) {
    test(`Start does not recover from ${name} ${ready ? "before Start" : "while awaiting prefetch"}`, async () => {
      const failure = await failureFor();
      const f = fixture();
      f.preload.select(first);
      await turn();
      if (ready) {
        f.requests[0].reject(failure);
        await turn();
      }
      const loaded = f.start({}, undefined, first);
      void loaded.catch(() => {});
      if (!ready) f.requests[0].reject(failure);
      await turn();
      assert.equal(f.requests.length, 1, "Start must not ask for more bytes");
      await assert.rejects(loaded, (error) => error === failure);
      assert.deepEqual(f.rendered, []);
    });
  }
}

for (const causeName of ["TimeoutError", "AbortError"]) {
  test(`an expired prefetch deadline permits recovery when fetch reports ${causeName}`, async () => {
    const reason = new DOMException("Prefetch deadline expired", causeName);
    const failure = await avatarDownloadFailure(async () => {
      throw reason;
    }, AbortSignal.abort(reason));
    const f = fixture();
    f.preload.select(first);
    await turn();
    f.requests[0].reject(failure);
    await turn();
    const loaded = f.start({}, undefined, first);
    void loaded.catch(() => {});
    await turn();
    assert.equal(f.requests.length, 2);
    f.requests[1].resolve(new ArrayBuffer(2));
    assert.equal(await loaded, f.model);
  });
}

test("a dropped prefetch response body also permits recovery", async () => {
  const failure = await avatarDownloadFailure(
    async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.error(new TypeError("Connection lost"));
          },
        }),
      ),
  );
  const f = fixture();
  f.preload.select(first);
  await turn();
  f.requests[0].reject(failure);
  await turn();
  const loaded = f.start({}, undefined, first);
  void loaded.catch(() => {});
  await turn();
  assert.equal(f.requests.length, 2);
  f.requests[1].resolve(new ArrayBuffer(2));
  assert.equal(await loaded, f.model);
});

test("an ordinary load without prefetch gets no extra recovery", async () => {
  const f = fixture();
  const loaded = f.start({}, undefined, first);
  const rejected = assert.rejects(loaded, (error) => error === NETWORK_FAILURE);
  await turn();
  f.requests[0].reject(NETWORK_FAILURE);
  await turn();
  assert.equal(f.requests.length, 1);
  await rejected;
  assert.deepEqual(f.rendered, []);
});

test("invalid selections cannot cancel a valid prefetch or provide a URL", async () => {
  const f = fixture();
  f.preload.select(first);
  await turn();
  assert.throws(
    () => f.preload.select("https://outside.invalid/model.vrm"),
    /unsupported avatar/,
  );
  assert.equal(f.requests[0].signal.aborted, false);
  f.requests[0].resolve(new ArrayBuffer(1));
});

test("a later Show uses the ordinary loader after the prefetch is consumed", async () => {
  const f = fixture();
  f.preload.select(first);
  await turn();
  f.requests[0].resolve(new ArrayBuffer(1));
  await f.start({}, undefined, first);
  const shown = f.start({}, undefined, first);
  await turn();
  assert.equal(f.requests.length, 2);
  assert.equal(f.requests[1].id, first);
  f.requests[1].resolve(new ArrayBuffer(1));
  await shown;
});
