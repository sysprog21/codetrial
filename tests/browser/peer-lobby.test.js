import assert from "node:assert/strict";
import {
  base,
  browserSuite,
  it,
  openPage,
  pollOnDemand,
  waitForWords,
} from "./suite.js";
import { INVITE_STORAGE_KEY } from "../../web/peer-lib.js";
import { until } from "./wait.js";
browserSuite();
// Where site data is blocked, reading the `sessionStorage` global throws. The
// peer lobby used to name that global at module scope for the invite fragment,
// so the page never left "Checking account...".
const blockSessionStorage = (page) =>
  page.addInitScript(() => {
    Object.defineProperty(window, "sessionStorage", {
      get() {
        throw new DOMException("blocked", "SecurityError");
      },
    });
  });
const initial = {
  sessionId: "session-a",
  status: "pending",
  version: 1,
  you: { slot: 1 },
  members: [
    { slot: 0, login: "alice", identity: "a", entered: false, ready: false },
    { slot: 1, login: "bob", identity: "b", entered: false, ready: false },
  ],
  currentRound: null,
};
async function setup(
  t,
  account = {
    signedIn: true,
    peerEnabled: true,
    identityVerified: true,
    user: { login: "bob" },
  },
) {
  const page = await openPage(t);
  await page.route("**/api/peer/profile", (route) =>
    route.fulfill({ json: { nickname: "Lucky7" } }),
  );
  await page.route("**/api/session", (route) =>
    route.fulfill({ json: account }),
  );
  await page.route("**/api/peer/sessions", (route) =>
    route.fulfill({ json: { sessions: [initial] } }),
  );
  await page.route("**/api/peer/sessions/session-a", (route) =>
    route.fulfill({ json: initial }),
  );
  return page;
}
it("a poll that works again clears the failure it reported", async (t) => {
  const page = await setup(t);
  await pollOnDemand(page);
  let down = false;
  await page.route("**/api/peer/sessions/session-a", (route) =>
    down
      ? route.fulfill({ status: 503, json: { code: "database_unavailable" } })
      : route.fulfill({ json: initial }),
  );
  await page.goto(`${base}/peer-lobby.html?session=session-a`);
  await page.locator("#peer-session").waitFor({ state: "visible" });
  await waitForWords(page, "#peer-status", "GitHub @bob");
  const poll = () => page.evaluate(() => window.poll());
  down = true;
  await poll();
  await waitForWords(page, "#peer-status", "The service is busy");
  down = false;
  await poll();
  await waitForWords(page, "#peer-status", "GitHub @bob");

  // A failure an action reported since is not the poll's to clear, though the
  // words are the same.
  down = true;
  await poll();
  await waitForWords(page, "#peer-status", "The service is busy");
  const held = Promise.withResolvers();
  await page.route("**/api/peer/sessions/session-a", async (route) => {
    await held.promise;
    await route.fulfill({ json: initial });
  });
  await page.route("**/session-a/enter", (route) =>
    route.fulfill({ status: 503, json: { code: "database_unavailable" } }),
  );
  const asked = page.waitForRequest("**/api/peer/sessions/session-a");
  await poll();
  await asked;
  const refused = page.waitForResponse("**/session-a/enter");
  await page.locator("#peer-enter").click();
  await (await refused).finished();
  const answered = page.waitForResponse("**/api/peer/sessions/session-a");
  held.resolve();
  await (await answered).finished();
  // Outwaits the page reading the answer, which should leave no trace.
  await page.evaluate(() => new Promise((done) => setTimeout(done, 100)));
  assert.match(
    await page.locator("#peer-status").textContent(),
    /The service is busy/,
  );
});
it("peer lobby keeps its hero stacked outside the home setup layout", async (t) => {
  const page = await setup(t);
  await page.goto(`${base}/peer-lobby.html`);
  for (const [width, height] of [
    [1280, 1000],
    [1280, 800],
    [375, 700],
  ]) {
    await page.setViewportSize({ width, height });
    const layout = await page.locator(".practice-hero").evaluate((hero) => {
      const badge = hero.querySelector(".practice-badge");
      const heading = hero.querySelector("h1");
      const lead = hero.querySelector("p");
      return {
        badge: badge.getBoundingClientRect().toJSON(),
        heading: heading.getBoundingClientRect().toJSON(),
        lead: lead.getBoundingClientRect().toJSON(),
        badgeMargin: parseFloat(getComputedStyle(badge).marginBottom),
        heroMargin: parseFloat(getComputedStyle(hero).marginBottom),
      };
    });
    for (const box of [layout.badge, layout.heading, layout.lead])
      assert.ok(box.width > 0 && box.height > 0, JSON.stringify(layout));
    assert.ok(
      layout.heading.top >= layout.badge.bottom,
      JSON.stringify(layout),
    );
    assert.ok(layout.lead.top >= layout.heading.bottom, JSON.stringify(layout));
    assert.ok(layout.badgeMargin > 0, JSON.stringify(layout));
    assert.ok(layout.heroMargin > 0, JSON.stringify(layout));
  }
});
it("signed-out invite survives fragment clearing and GitHub sign-in", async (t) => {
  const page = await setup(t, { signedIn: false });
  await page.route("**/api/login?next=peer-join", (route) =>
    route.fulfill({ contentType: "text/html", body: "Sign in" }),
  );
  await page.goto(`${base}/peer-lobby.html#invite=secret`);
  await page.waitForURL("**/api/login?next=peer-join");
  assert.equal(
    await page.evaluate(
      (key) => sessionStorage.getItem(key),
      INVITE_STORAGE_KEY,
    ),
    "secret",
  );
});
it("an invite link names site data when session storage is blocked", async (t) => {
  const page = await setup(t);
  await blockSessionStorage(page);
  await page.goto(`${base}/peer-lobby.html#invite=secret`);
  await waitForWords(page, "#peer-status", "Peer practice needs site data");
  assert.match(
    await page.locator("#peer-status").textContent(),
    /open the invite link again/,
  );
  assert.equal(new URL(page.url()).hash, "");
});
it("peer lobby names site data when session storage is blocked without an invite", async (t) => {
  const page = await setup(t);
  await blockSessionStorage(page);
  await page.goto(`${base}/peer-lobby.html`);
  await waitForWords(page, "#peer-status", "Peer practice needs site data");
  const statusText = await page.locator("#peer-status").textContent();
  assert.match(statusText, /^Peer practice needs site data/);
  assert.match(statusText, /reload this page/);
  assert.doesNotMatch(statusText, /open the invite link again/);
});
it("an invite link names site data when session storage refuses writes", async (t) => {
  const page = await setup(t);
  await page.addInitScript((key) => {
    const area = window.sessionStorage;
    const write = area.setItem.bind(area);
    area.setItem = (name, value) => {
      if (name === key) throw new DOMException("blocked", "SecurityError");
      return write(name, value);
    };
  }, INVITE_STORAGE_KEY);
  await page.goto(`${base}/peer-lobby.html#invite=secret`);
  await waitForWords(page, "#peer-status", "Peer practice needs site data");
  assert.match(
    await page.locator("#peer-status").textContent(),
    /open the invite link again/,
  );
  assert.equal(new URL(page.url()).hash, "");
});
it("signed-in invite accepted once and its token cleared", async (t) => {
  const page = await setup(t);
  let accepts = 0;
  await page.route("**/api/peer/invites/accept", (route) => {
    accepts++;
    assert.equal(route.request().postDataJSON().token, "secret");
    return route.fulfill({ json: initial });
  });
  await page.goto(`${base}/peer-lobby.html#invite=secret`);
  await page.locator("#peer-session").waitFor({ state: "visible" });
  await page.waitForFunction(
    () => !sessionStorage.getItem("codetrial:peerInvite"),
  );
  assert.equal(accepts, 1);
  assert.equal(new URL(page.url()).hash, "");
});
it("unavailable invitation explains recovery", async (t) => {
  const page = await setup(t);
  await page.route("**/api/peer/invites/accept", (route) =>
    route.fulfill({ status: 410, json: { code: "invite_unavailable" } }),
  );
  await page.goto(`${base}/peer-lobby.html#invite=expired`);
  await waitForWords(page, "#peer-status", "unavailable");
  assert.match(await page.locator("#peer-status").textContent(), /new link/);
});
it("a rejected invitation is forgotten, so a reload does not retry it", async (t) => {
  const page = await setup(t);
  let accepts = 0;
  await page.route("**/api/peer/invites/accept", (route) => {
    accepts++;
    return route.fulfill({ status: 410, json: { code: "invite_unavailable" } });
  });
  await page.goto(`${base}/peer-lobby.html#invite=expired`);
  await waitForWords(page, "#peer-status", "unavailable");
  assert.equal(
    await page.evaluate(
      (key) => sessionStorage.getItem(key),
      INVITE_STORAGE_KEY,
    ),
    null,
  );
  await page.reload();
  await page.locator("#peer-content").waitFor({ state: "visible" });
  assert.equal(accepts, 1, "a reload retried the dead invitation");
});
it("a failed session list read does not stop the session from polling", async (t) => {
  const page = await setup(t);
  let reads = 0;
  await page.route("**/api/peer/invites/accept", (route) =>
    route.fulfill({ json: initial }),
  );
  await page.route("**/api/peer/sessions/session-a", (route) => {
    reads++;
    return route.fulfill({ json: initial });
  });
  await page.route("**/api/peer/sessions", (route) =>
    route.fulfill({ status: 500, json: { code: "database_unavailable" } }),
  );
  await page.clock.install();
  await page.goto(`${base}/peer-lobby.html#invite=secret`);
  await page.locator("#peer-session").waitFor({ state: "visible" });
  await waitForWords(page, "#peer-status", "busy");
  const settled = reads;
  for (let tick = 0; reads === settled && tick < 10; tick++) {
    await page.clock.runFor(5000);
    // Yield so the poll's fetch response is handled before the next tick.
    await page.waitForTimeout(50);
  }
  assert.ok(reads > settled, "the session was never polled again");
});
it("a session that appears is announced in words and takes focus", async (t) => {
  const page = await setup(t);
  await page.route("**/api/peer/invites/accept", (route) =>
    route.fulfill({ json: initial }),
  );
  await page.goto(`${base}/peer-lobby.html#invite=secret`);
  await page.locator("#peer-session").waitFor({ state: "visible" });
  assert.equal(
    await page.evaluate(() => document.activeElement?.id),
    "session-title",
  );
  assert.equal(
    await page.locator("#peer-session-status").textContent(),
    "Waiting for you both to enter and get ready.",
  );
  assert.equal(
    await page.locator("#peer-session-status").getAttribute("role"),
    "status",
  );
});

it("the round length field stops at the longest round the server accepts", async (t) => {
  const page = await setup(t, {
    signedIn: true,
    peerEnabled: true,
    peerMaxRoundMinutes: 45,
    identityVerified: true,
    user: { login: "bob" },
  });
  await page.goto(`${base}/peer-lobby.html`);
  await page.locator("#peer-content").waitFor({ state: "visible" });
  assert.equal(
    await page.locator('[name="roundMinutes"]').getAttribute("max"),
    "45",
  );
});

for (const fails of [false, true])
  it(`a poll of the session left behind that ${fails ? "fails" : "answers"} does not undo a new one`, async (t) => {
    const page = await setup(t);
    await pollOnDemand(page);
    await page.goto(`${base}/peer-lobby.html?session=session-a`);
    await page.locator("#peer-session").waitFor({ state: "visible" });
    let release;
    const held = new Promise((resolve) => (release = resolve));
    let answered;
    const done = new Promise((resolve) => (answered = resolve));
    await page.route("**/api/peer/sessions/session-a", async (route) => {
      await held;
      await route.fulfill(
        fails
          ? { status: 503, json: { code: "database_unavailable" } }
          : { json: initial },
      );
      answered();
    });
    await page.route("**/api/peer/sessions", (route) =>
      route.fulfill({
        json:
          route.request().method() === "POST"
            ? {
                ...initial,
                sessionId: "session-b",
                you: { slot: 0 },
                members: initial.members.slice(0, 1),
                inviteToken: "fresh",
              }
            : { sessions: [initial] },
      }),
    );
    await page.route("**/api/peer/sessions/session-b", (route) =>
      route.fulfill({ json: { ...initial, sessionId: "session-b" } }),
    );
    const polled = page.waitForRequest("**/api/peer/sessions/session-a");
    await page.evaluate(() => window.poll());
    await polled;
    await page.evaluate(() =>
      document.querySelector("#peer-create").requestSubmit(),
    );
    const link = () =>
      page.locator("#peer-open-interview").getAttribute("href");
    await page.waitForFunction(() =>
      document.querySelector("#peer-open-interview").href.includes("session-b"),
    );
    // The action writes this last, and would hide what the poll wrote before.
    await waitForWords(page, "#peer-status", "Session updated.");
    release();
    await done;
    // The fulfilled poll still has its body read in the page. A tick sends the
    // next poll only once that one has let go, after it chose not to render.
    let followed = 0;
    page.on("request", (request) => {
      if (request.url().endsWith("/api/peer/sessions/session-b")) followed++;
    });
    await until(async () => {
      if (followed > 0) return true;
      await page.evaluate(() => window.poll());
      return false;
    }, "a poll after the held one let go");
    assert.match(await link(), /session-b/);
    assert.equal(
      await page.locator("#peer-status").textContent(),
      "Session updated.",
    );
  });
