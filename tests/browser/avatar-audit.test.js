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
import { MODEL_MAX_BYTES } from "../../web/avatar/model.js";
import { withFetch } from "./source.js";

function model(id, body = "abc") {
  return {
    id,
    url: `https://example.com/${id}.vrm`,
    bytes: Buffer.byteLength(body),
    sha256: createHash("sha256").update(body).digest("hex"),
  };
}

/// Audits `models` against a stubbed origin and counts the requests.
async function scan(models, respond) {
  const calls = [];
  const results = await withFetch(
    async (url) => {
      calls.push(url);
      return respond(url, calls.length);
    },
    () => auditModels(models),
  );
  return { calls, results };
}

test("the asset audit fetches and verifies every descriptor", async () => {
  const models = [model("one"), model("two")];
  const { calls, results } = await scan(models, () => new Response("abc"));
  assert.deepEqual(
    calls,
    models.map((entry) => entry.url),
  );
  assert.deepEqual(
    results.map((entry) => [entry.id, entry.kind, entry.error]),
    [
      ["one", null, null],
      ["two", null, null],
    ],
  );
  assert.equal(auditReport(results).findings, false);
});

// The request counts are the browser loader's own: a status is an answer, and a
// dropped connection, a short body or wrong bytes are asked for once more.
for (const [name, response, kind, requests, expected] of [
  [
    "HTTP 404",
    () => new Response(null, { status: 404 }),
    "unreachable",
    1,
    /answered 404/,
  ],
  [
    "HTTP 503",
    () => new Response(null, { status: 503 }),
    "unreachable",
    1,
    /answered 503/,
  ],
  [
    "a dropped connection",
    () => {
      throw new TypeError("offline");
    },
    "unreachable",
    2,
    /could not be fetched: offline/,
  ],
  [
    "a dropped body",
    () =>
      new Response(
        new ReadableStream({
          pull(controller) {
            controller.error(new TypeError("reset"));
          },
        }),
      ),
    "unreachable",
    2,
    /partway through the body: reset/,
  ],
  ["no body", () => new Response(null), "unreachable", 1, /with no body/],
  ["wrong bytes", () => new Response("abd"), "digest", 2, /SHA-256/],
  ["a short body", () => new Response("ab"), "size", 2, /sent 2 bytes/],
  ["a long body", () => new Response("abcd"), "size", 1, /sent more than/],
  [
    "an oversized declaration",
    () => new Response("abc", { headers: { "content-length": "4" } }),
    "size",
    1,
    /declared 4 bytes/,
  ],
  [
    "an unreadable declaration",
    () => new Response("abc", { headers: { "content-length": "a`b" } }),
    "size",
    1,
    /unreadable Content-Length: a b$/,
  ],
]) {
  test(`the asset audit reports ${name} and still checks the next model`, async () => {
    const one = model("one");
    const two = model("two");
    const { calls, results } = await scan([one, two], (url) =>
      url === one.url ? response() : new Response("abc"),
    );
    assert.equal(calls.filter((url) => url === one.url).length, requests);
    assert.equal(results[0].kind, kind);
    assert.match(results[0].error, expected);
    assert.equal(results[1].error, null);
    assert.equal(auditReport(results).findings, true);
  });
}

test("a short read the browser would recover from is not a finding", async () => {
  const { calls, results } = await scan(
    [model("one")],
    (_url, call) => new Response(call === 1 ? "ab" : "abc"),
  );
  assert.equal(calls.length, 2);
  assert.equal(auditReport(results).findings, false);
});

test("an invalid descriptor size is a finding without a request", async () => {
  const { calls, results } = await scan(
    [{ ...model("one"), bytes: MODEL_MAX_BYTES + 1 }],
    () => new Response("abc"),
  );
  assert.equal(calls.length, 0);
  assert.equal(results[0].kind, "size");
});

test("an error that says nothing about the asset leaves the scan incomplete", async (t) => {
  t.mock.method(crypto.subtle, "digest", async () => {
    throw new Error("no digest");
  });
  await assert.rejects(
    scan([model("one")], () => new Response("abc")),
    /no digest/,
  );
});

const fingerprint = (rows) =>
  auditReport(rows).markdown.match(/Findings fingerprint: `([^`]+)`/)[1];

test("asset fingerprints ignore order but change when a finding changes", () => {
  const a = { ...model("a"), kind: "unreachable", error: "HTTP 404" };
  const b = { ...model("b"), kind: "unreachable", error: "HTTP 500" };
  assert.equal(fingerprint([a, b]), fingerprint([b, a]));
  assert.notEqual(fingerprint([a, b]), fingerprint([a]));
});

test("audit fingerprints identify the model and failure class, not the detail", async () => {
  const audit = async (body) =>
    (await scan([model("one")], () => new Response(body))).results;
  const oneByte = await audit("a");
  const twoBytes = await audit("ab");
  assert.notEqual(oneByte[0].error, twoBytes[0].error);
  assert.equal(fingerprint(oneByte), fingerprint(twoBytes));
  assert.notEqual(fingerprint(oneByte), fingerprint(await audit("abd")));
});

test("an empty registry cannot produce a clean availability report", async () => {
  await assert.rejects(() => auditModels([]), /empty/);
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
        assert.equal(text.match(/answered 404/g).length, 2);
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
