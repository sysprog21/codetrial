import { createHash } from "node:crypto";
import { appendFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { SUPPORTED_MODELS, MODEL_MAX_BYTES } from "../web/avatar/model.js";
import { LOAD_TIMEOUT_MS } from "../web/avatar/avatar.js";

async function checkAttempt(model, fetchImpl, maxBytes, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(new Error("download timed out")),
    timeoutMs,
  );
  let reader;
  let kind = "size";
  let retryable = false;
  try {
    if (!Number.isSafeInteger(model.bytes) || model.bytes <= 0)
      throw new Error("invalid descriptor byte count");
    if (model.bytes > maxBytes)
      throw new Error("descriptor exceeds size ceiling");
    kind = "unreachable";
    retryable = true;
    const response = await fetchImpl(model.url, {
      signal: controller.signal,
      redirect: "error",
    });
    retryable =
      response.status === 408 ||
      response.status === 429 ||
      response.status >= 500;
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    retryable = false;
    if (!response.body) throw new Error("no response body");
    reader = response.body.getReader();
    const hash = createHash("sha256");
    let bytes = 0;
    for (;;) {
      kind = "unreachable";
      retryable = true;
      const { done, value } = await reader.read();
      retryable = false;
      if (done) break;
      kind = "size";
      bytes += value.byteLength;
      if (bytes > maxBytes) throw new Error("response exceeds size ceiling");
      if (bytes > model.bytes)
        throw new Error(
          `size mismatch: expected ${model.bytes}, received at least ${bytes}`,
        );
      hash.update(value);
    }
    kind = "size";
    if (bytes !== model.bytes)
      throw new Error(
        `size mismatch: expected ${model.bytes}, received ${bytes}`,
      );
    kind = "digest";
    if (hash.digest("hex") !== model.sha256)
      throw new Error("SHA-256 mismatch");
    return null;
  } catch (error) {
    return {
      kind,
      retryable,
      error: String(error.message).replace(/[\r\n`]/g, " "),
    };
  } finally {
    clearTimeout(timer);
    controller.abort();
    // Cleanup must not replace a delivery failure or wait on an unresponsive host.
    void reader?.cancel().catch(() => {});
    reader?.releaseLock();
  }
}

async function checkModel(model, fetchImpl, maxBytes, timeoutMs) {
  const first = await checkAttempt(model, fetchImpl, maxBytes, timeoutMs);
  return first?.retryable
    ? checkAttempt(model, fetchImpl, maxBytes, timeoutMs)
    : first;
}

export async function auditModels({
  models = SUPPORTED_MODELS,
  fetchImpl = globalThis.fetch,
  maxBytes = MODEL_MAX_BYTES,
  timeoutMs = LOAD_TIMEOUT_MS,
} = {}) {
  if (!models.length) throw new Error("empty supported-model registry");
  const results = [];
  for (const model of models) {
    const failure = await checkModel(model, fetchImpl, maxBytes, timeoutMs);
    results.push({
      id: model.id,
      url: model.url,
      kind: failure?.kind ?? null,
      error: failure?.error ?? null,
    });
  }
  return results;
}

export function auditReport(results) {
  const failures = results.filter((result) => result.error !== null);
  const fingerprint = createHash("sha256")
    .update(
      JSON.stringify(
        failures
          .map(({ id, kind }) => ({ id, kind }))
          .toSorted((a, b) => a.id.localeCompare(b.id)),
      ),
    )
    .digest("hex");
  const lines = ["# Avatar asset availability audit", ""];
  for (const result of results)
    lines.push(
      `- [${result.id}](${result.url}): ${result.error ?? "verified size and SHA-256"}`,
    );
  lines.push("", `Findings fingerprint: \`${fingerprint}\``, "");
  return { findings: failures.length > 0, markdown: lines.join("\n") };
}

async function main() {
  const { values } = parseArgs({ options: { report: { type: "string" } } });
  const { findings, markdown } = auditReport(await auditModels());
  if (values.report) await writeFile(values.report, markdown);
  if (process.env.GITHUB_STEP_SUMMARY)
    await appendFile(process.env.GITHUB_STEP_SUMMARY, markdown);
  if (process.env.GITHUB_OUTPUT)
    await appendFile(process.env.GITHUB_OUTPUT, `findings=${findings}\n`);
  console.log(markdown);
  process.exitCode = Number(findings);
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 2;
  });
}
