const { readFileSync } = require("node:fs");
const { join } = require("node:path");

// Read the page's budget without importing interview.js, which runs the page.
const source = readFileSync(join(__dirname, "../web/interview.js"), "utf8");
const budget = /^const LIVEKIT_SDK_LOAD_TIMEOUT_MS = (\d(?:_?\d)*);$/m.exec(
  source,
);
const SDK_WAIT_MS = Number(budget?.[1].replaceAll("_", ""));
if (!Number.isSafeInteger(SDK_WAIT_MS) || SDK_WAIT_MS <= 0)
  throw new Error(
    "Expected a positive LIVEKIT_SDK_LOAD_TIMEOUT_MS in web/interview.js",
  );

module.exports = { SDK_WAIT_MS };
