// The behavioral round locks the editor, and the agent grades the last code it
// was sent before that. These hold what the page keeps for its report to it.
import assert from "node:assert/strict";
import {
  browserSuite,
  fakeRoom,
  gotoInterview,
  it,
  joinRoom,
  mediaBrowser,
} from "./suite.js";

browserSuite();

// A 10-minute interview reserves its last 8 for the behavioral round.
const TO_RESERVE_MS = 2 * 60_000;

async function interview(t) {
  const page = await (await mediaBrowser(t)).newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  t.after(() => assert.deepEqual(errors, []));
  await fakeRoom(page);
  await gotoInterview(
    page,
    "problem=chargeback-pair-match&loop=coding_behavioral&language=javascript",
  );
  await joinRoom(page);
  await page.waitForFunction(() =>
    /^\d+:\d\d$/.test(document.querySelector("#timer").textContent.trim()),
  );
  // Not before the join: the microphone check runs on real time.
  await page.clock.install();
  return page;
}

const roundAsked = (page) =>
  page.waitForFunction(() =>
    window.__published.some(
      ({ payload }) => payload.type === "round_transition",
    ),
  );
const answerRound = (page, status) =>
  page.evaluate(
    (status) =>
      window.__handlers.DataReceived(
        new TextEncoder().encode(
          JSON.stringify({ type: "round_state", round: "behavioral", status }),
        ),
        { identity: "agent-fake-room", kind: "AGENT" },
        undefined,
        "control",
      ),
    status,
  );

it("the behavioral round keeps the language it opened on", async (t) => {
  const page = await interview(t);
  await page.fill("#editor", "// graded\n");
  await page.clock.fastForward(TO_RESERVE_MS);
  await roundAsked(page);
  const offered = () =>
    page.$$eval("#language-select option:not(:disabled)", (options) =>
      options.map(({ value }) => value),
    );
  assert.ok((await offered()).length > 1);
  await answerRound(page, "started");
  assert.deepEqual(await offered(), ["javascript"]);
  // A menu already open when the round starts can still deliver a pick.
  await page.evaluate(() => {
    const picker = document.querySelector("#language-select");
    picker.value = "java";
    picker.dispatchEvent(new Event("change"));
  });
  assert.equal(await page.inputValue("#language-select"), "javascript");
  assert.equal(await page.inputValue("#editor"), "// graded\n");
});
