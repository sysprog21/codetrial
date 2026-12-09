// A node:test reporter that prints how long each suite file took, for
// scripts/browser-durations.py to read back out of a CI log.

import { basename } from "node:path";

export default async function* (source) {
  for await (const { type, data } of source) {
    // The record named after the file itself covers its process start and
    // hooks, which the times of its tests leave out.
    if (type !== "test:complete" || data.nesting !== 0 || !data.file) continue;
    if (basename(data.name) !== basename(data.file)) continue;
    // A failed suite may have stopped early, so its time says nothing about
    // a full run.
    if (!data.details.passed) continue;
    const seconds = (data.details.duration_ms / 1000).toFixed(2);
    yield `browser-time ${seconds} ${basename(data.file)}\n`;
  }
}
