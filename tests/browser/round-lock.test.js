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

const published = (page) => page.evaluate(() => window.__published);
const codeOf = (packets) =>
  packets.filter(({ topic }) => topic === "code_update");
const asksForRound = ({ payload }) => payload.type === "round_transition";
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
/// The control messages sent, once one of `type` is among them.
async function controlsUpTo(page, type) {
  await page.waitForFunction(
    (type) => window.__published.some(({ payload }) => payload.type === type),
    type,
  );
  return (await published(page)).map(({ payload }) => payload.type);
}
/// A burst of typing inside one task, so no timer can run during it.
const burst = (page) =>
  page.evaluate(() => {
    document.querySelector("#editor").focus();
    for (let key = 0; key < 80; key++)
      document.execCommand("insertText", false, "x");
  });
/// Types with no pause as long as the debounce until `until` settles.
async function typeUntil(page, until) {
  let done = false;
  const settled = until.finally(() => (done = true));
  await page.focus("#editor");
  while (!done) await page.keyboard.type("x", { delay: 20 });
  await settled;
}

it("an editor locked mid-word holds the code the agent was sent", async (t) => {
  const page = await interview(t);
  await page.clock.fastForward(TO_RESERVE_MS - 3000);
  await typeUntil(
    page,
    roundAsked(page).then(async () => {
      const sent = await published(page);
      const before = codeOf(sent.slice(0, sent.findIndex(asksForRound)));
      assert.match(
        before.at(-1).payload.code,
        /x/,
        "what was typed before the request goes ahead of it",
      );
      // The answer finds the candidate still typing.
      const typed = (await page.inputValue("#editor")).length;
      await page.waitForFunction(
        (typed) => document.querySelector("#editor").value.length > typed + 5,
        typed,
      );
      await answerRound(page, "started");
    }),
  );
  assert.equal(await page.locator("#editor").isDisabled(), true);
  assert.equal(
    codeOf(await published(page)).at(-1).payload.code,
    await page.inputValue("#editor"),
  );
});

it("a language picked while the round is being opened is sent at once", async (t) => {
  const page = await interview(t);
  await page.clock.fastForward(TO_RESERVE_MS);
  await roundAsked(page);
  // Picked and answered in one turn, so no debounce can have run between.
  await page.evaluate(() => {
    const picker = document.querySelector("#language-select");
    picker.value = "python";
    picker.dispatchEvent(new Event("change"));
  });
  await answerRound(page, "started");
  assert.equal(
    codeOf(await published(page)).at(-1).payload.language,
    await page.inputValue("#language-select"),
  );
});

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

it("a skipped round leaves the languages and the debounce as they were", async (t) => {
  const page = await interview(t);
  await page.clock.fastForward(TO_RESERVE_MS);
  await roundAsked(page);
  await answerRound(page, "skipped");
  const sent = codeOf(await published(page)).length;
  await page.selectOption("#language-select", "python");
  await page.waitForFunction(
    (sent) =>
      window.__published.filter((p) => p.topic === "code_update").length > sent,
    sent,
  );
  await burst(page);
  assert.equal(
    codeOf(await published(page)).length,
    sent + 1,
    "typing waits out the debounce again",
  );
});

it("code written while disconnected goes ahead of the round request", async (t) => {
  const page = await interview(t);
  await page.evaluate(() => window.__handlers.Reconnecting());
  await page.clock.fastForward(TO_RESERVE_MS);
  // A tick past the boundary, which would have queued the request.
  await page.waitForFunction(() =>
    /^0?7:/.test(document.querySelector("#timer").textContent),
  );
  await page.fill("#editor", "// written offline\n");
  await page.evaluate(() => window.__handlers.Reconnected());
  await roundAsked(page);
  const sent = await published(page);
  const before = codeOf(sent.slice(0, sent.findIndex(asksForRound)));
  assert.equal(before.at(-1).payload.code, "// written offline\n");
});

it("typing while disconnected leaves room in the queue for the end", async (t) => {
  const page = await interview(t);
  await page.clock.fastForward(TO_RESERVE_MS);
  await roundAsked(page);
  await page.evaluate(() => window.__handlers.Reconnecting());
  await burst(page);
  await page.click("#end");
  await page.evaluate(() => window.__handlers.Reconnected());
  await page.waitForFunction(() =>
    window.__published.some(({ payload }) => payload.type === "end_interview"),
  );
});

it("after a long outage the time warning waits for the round to be answered", async (t) => {
  const page = await interview(t);
  await page.evaluate(() => window.__handlers.Reconnecting());
  await burst(page);
  await page.clock.fastForward(5.5 * 60_000);
  // Ticks have to pass during the outage, or none could queue the warning.
  await page.waitForFunction(() =>
    /^0?4:/.test(document.querySelector("#timer").textContent),
  );
  await page.evaluate(() => window.__handlers.Reconnected());
  const early = await controlsUpTo(page, "round_transition");
  assert.ok(!early.includes("time_warning"), `${early}`);
  await answerRound(page, "started");
  await controlsUpTo(page, "time_warning");
});

it("typing waits out the debounce again when no answer comes", async (t) => {
  const page = await interview(t);
  await page.clock.fastForward(TO_RESERVE_MS);
  await roundAsked(page);
  await page.clock.fastForward(10_000);
  const sent = codeOf(await published(page)).length;
  await burst(page);
  assert.equal(codeOf(await published(page)).length, sent);
  // Nor does the missing answer hold back the warning.
  await page.clock.fastForward(3 * 60_000);
  await controlsUpTo(page, "time_warning");
});

it("time running out in one late tick ends without asking for the round", async (t) => {
  const page = await interview(t);
  await page.clock.fastForward(10 * 60_000);
  const types = await controlsUpTo(page, "end_interview");
  assert.ok(!types.includes("round_transition"), `${types}`);
});
