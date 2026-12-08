import { createHash } from "node:crypto";
import { appendFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import {
  SUPPORTED_MODELS,
  failureKind,
  modelBytes,
} from "../web/avatar/model.js";

/// Loads each model the way a candidate's browser does, retry and deadline
/// included, so a finding means a candidate would have lost that appearance.
/// The null cache keeps every run on the network.
export async function auditModels(models = SUPPORTED_MODELS) {
  if (!models.length) throw new Error("empty supported-model registry");
  const results = [];
  for (const model of models) {
    const result = { id: model.id, url: model.url, kind: null, error: null };
    try {
      await modelBytes(model, null);
    } catch (error) {
      result.kind = failureKind(error);
      // Not an answer about the asset, so the scan is incomplete.
      if (result.kind === null) throw error;
      result.error = [error.message, error.cause?.message]
        .filter(Boolean)
        .join(": ")
        .replace(/[\r\n`]/g, " ");
    }
    results.push(result);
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
