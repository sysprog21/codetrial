import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  mkdtempSync,
  writeFileSync,
  readFileSync,
  rmSync,
  existsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { auditModels, auditReport } from "../../scripts/audit-avatar.mjs";

function model(id, body = "abc") {
  return {
    id,
    url: `https://example.com/${id}.vrm`,
    bytes: Buffer.byteLength(body),
    sha256: createHash("sha256").update(body).digest("hex"),
  };
}

test("the asset audit fetches and verifies every descriptor", async () => {
  const models = [model("one"), model("two")];
  const calls = [];
  const results = await auditModels({
    models,
    fetchImpl: async (url, options) => {
      calls.push(url);
      assert.equal(options.redirect, "error");
      assert.ok(options.signal instanceof AbortSignal);
      return new Response("abc");
    },
  });
  assert.deepEqual(
    calls,
    models.map((entry) => entry.url),
  );
  assert.equal(results.length, 2);
  assert.ok(results.every((entry) => entry.error === null));
  assert.equal(auditReport(results).findings, false);
});

for (const [name, response, expected] of [
  ["HTTP refusal", () => new Response(null, { status: 404 }), /HTTP 404/],
  [
    "transport",
    () => {
      throw new Error("offline");
    },
    /offline/,
  ],
  ["digest", () => new Response("abd"), /SHA-256 mismatch/],
  ["short body", () => new Response("ab"), /size mismatch/],
  ["long body", () => new Response("abcd"), /size mismatch/],
  ["empty response", () => new Response(null), /no response body/],
]) {
  test(`the asset audit reports ${name} and still checks the next model`, async () => {
    let calls = 0;
    const results = await auditModels({
      models: [model("one"), model("two")],
      fetchImpl: async (url) => {
        calls++;
        return url === model("one").url ? response() : new Response("abc");
      },
    });
    assert.equal(calls, name === "transport" ? 3 : 2);
    assert.equal(results.length, 2);
    assert.match(results[0].error, expected);
    assert.equal(results[1].error, null);
    assert.equal(auditReport(results).findings, true);
  });
}

test("the asset audit rejects a descriptor above the ceiling before fetching", async () => {
  const body = "123456789";
  let calls = 0;
  const [result] = await auditModels({
    models: [model("one", body)],
    maxBytes: 8,
    fetchImpl: async () => {
      calls++;
      return new Response(body);
    },
  });
  assert.equal(calls, 0);
  assert.equal(result.kind, "size");
  assert.match(result.error, /descriptor exceeds size ceiling/);
});

test("the asset audit bounds a streamed response without Content-Length", async () => {
  let cancelled = false;
  const results = await auditModels({
    models: [model("one")],
    maxBytes: 8,
    fetchImpl: async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new Uint8Array(9));
          },
          cancel() {
            cancelled = true;
          },
        }),
      ),
  });
  assert.equal(results[0].kind, "size");
  assert.match(results[0].error, /size mismatch/);
  assert.equal(cancelled, true);
});

for (const phase of ["headers", "body"]) {
  test(`the asset audit deadline covers ${phase}`, async () => {
    const results = await auditModels({
      models: [model("one")],
      timeoutMs: 5,
      fetchImpl: async (url, { signal }) => {
        if (phase === "headers") {
          return new Promise((resolve, reject) => {
            signal.addEventListener("abort", () => reject(signal.reason), {
              once: true,
            });
          });
        }
        return new Response(
          new ReadableStream({
            start(controller) {
              signal.addEventListener(
                "abort",
                () => controller.error(signal.reason),
                { once: true },
              );
            },
          }),
        );
      },
    });
    assert.match(results[0].error, /timed out/);
  });
}

const fingerprint = (rows) =>
  auditReport(rows).markdown.match(/Findings fingerprint: `([^`]+)`/)[1];

test("asset fingerprints ignore order but change when a finding changes", () => {
  const a = { ...model("a"), kind: "unreachable", error: "HTTP 404" };
  const b = { ...model("b"), kind: "unreachable", error: "HTTP 500" };
  assert.equal(fingerprint([a, b]), fingerprint([b, a]));
  assert.notEqual(fingerprint([a, b]), fingerprint([a]));
});

test("audit fingerprints identify the model and failure class, not the detail", async () => {
  const models = [model("one")];
  const scan = (body) =>
    auditModels({ models, fetchImpl: async () => new Response(body) });
  const oneByte = await scan("a");
  const twoBytes = await scan("ab");
  assert.notEqual(oneByte[0].error, twoBytes[0].error);
  assert.equal(fingerprint(oneByte), fingerprint(twoBytes));
  assert.notEqual(fingerprint(oneByte), fingerprint(await scan("abd")));
});

for (const status of [408, 429, 503])
  test(`the audit retries a transient HTTP ${status} once before opening a finding`, async () => {
    const signals = [];
    const results = await auditModels({
      models: [model("one")],
      fetchImpl: async (_url, { signal }) => {
        signals.push(signal);
        return signals.length === 1
          ? new Response(null, { status })
          : new Response("abc");
      },
    });
    assert.equal(signals.length, 2);
    assert.notEqual(signals[0], signals[1]);
    assert.equal(auditReport(results).findings, false);
  });

test("an empty registry cannot produce a clean availability report", async () => {
  await assert.rejects(() => auditModels({ models: [] }), /empty/);
});

test("the audit CLI writes findings for both models and preserves incomplete output", () => {
  const root = mkdtempSync(join(tmpdir(), "codetrial-avatar-audit-"));
  try {
    const preload = join(root, "offline.mjs");
    writeFileSync(
      preload,
      "globalThis.fetch = async () => new Response(null, { status: 404 });",
    );
    for (const complete of [true, false]) {
      const report = join(root, complete ? "report.md" : "missing/report.md");
      const output = join(root, `output-${complete}`);
      const summary = join(root, `summary-${complete}`);
      const result = spawnSync(
        process.execPath,
        [
          "--import",
          preload,
          fileURLToPath(
            new URL("../../scripts/audit-avatar.mjs", import.meta.url),
          ),
          "--report",
          report,
        ],
        {
          encoding: "utf8",
          timeout: 10000,
          env: {
            ...process.env,
            GITHUB_OUTPUT: output,
            GITHUB_STEP_SUMMARY: summary,
          },
        },
      );
      assert.equal(result.status, complete ? 1 : 2, result.stderr);
      if (complete) {
        const text = readFileSync(report, "utf8");
        assert.match(text, /jim-business-male-04/);
        assert.equal(text.match(/HTTP 404/g).length, 2);
        assert.equal(readFileSync(summary, "utf8"), text);
        assert.equal(readFileSync(output, "utf8"), "findings=true\n");
      } else {
        assert.equal(existsSync(output), false);
        assert.equal(existsSync(summary), false);
      }
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
