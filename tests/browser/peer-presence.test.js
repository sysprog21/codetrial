import assert from "node:assert/strict";
import {
  base,
  browserSuite,
  it,
  openPage,
  pollOnDemand,
  waitForWords,
  serveLiveKit,
} from "./suite.js";
import { until } from "./wait.js";
browserSuite();
async function fixture(t) {
  const page = await openPage(t);
  await page.route("**/api/peer/profile", (route) =>
    route.fulfill({ json: { nickname: "Lucky7" } }),
  );
  await page.route("**/api/session", (route) =>
    route.fulfill({
      json: {
        signedIn: true,
        identityVerified: true,
        peerEnabled: true,
        user: { login: "alice" },
      },
    }),
  );
  await page.route("**/api/peer/sessions", (route) =>
    route.fulfill({ json: { sessions: [] } }),
  );
  await serveLiveKit(
    page,
    `window.waitingConnects=0;window.waitingDisconnects=0;window.LivekitClient={Room:class{async connect(){window.waitingConnects++}async disconnect(){window.waitingDisconnects++}}};`,
  );
  return page;
}
it("availability requires opt-in and opting out leaves the waiting room", async (t) => {
  const page = await fixture(t);
  let published = 0,
    removed = 0;
  let active = false;
  await page.route("**/api/peer/lobby", (route) =>
    route.fulfill({
      json: {
        available: [],
        requests: [],
        you: { availabilityId: active ? "mine" : null },
      },
    }),
  );
  await page.route("**/api/peer/availability", (route) => {
    if (route.request().method() === "DELETE") {
      removed++;
      active = false;
      return route.fulfill({ json: {} });
    }
    published++;
    active = true;
    return route.fulfill({
      json: {
        availabilityId: "mine",
        url: "wss://example",
        token: "token",
        room: "waiting-room",
      },
    });
  });
  await page.goto(`${base}/peer-lobby.html`);
  await page.locator("#peer-content").waitFor({ state: "visible" });
  assert.equal(await page.locator("#peer-available").isDisabled(), true);
  assert.equal(published, 0);
  await page.locator("#peer-opt-in").check();
  await page.locator("#peer-available").click();
  await page.waitForFunction(() => window.waitingConnects === 1);
  await waitForWords(page, "#peer-presence-status", "You are visible");
  assert.equal(removed, 0);
  assert.equal(published, 1);
  await page.locator("#peer-opt-in").uncheck();
  await page.waitForFunction(() => window.waitingDisconnects === 1);
  assert.equal(removed, 1);
});
it("opting out while availability is being created withdraws it", async (t) => {
  const page = await fixture(t);
  let removed = 0;
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  await page.route("**/api/peer/lobby", (route) =>
    route.fulfill({
      json: { available: [], requests: [], you: { availabilityId: null } },
    }),
  );
  await page.route("**/api/peer/availability", async (route) => {
    if (route.request().method() === "DELETE") {
      removed++;
      return route.fulfill({ json: {} });
    }
    await gate;
    return route.fulfill({
      json: { availabilityId: "mine", url: "wss://example", token: "token" },
    });
  });
  await page.goto(`${base}/peer-lobby.html`);
  await page.locator("#peer-content").waitFor({ state: "visible" });
  await page.locator("#peer-opt-in").check();
  await page.locator("#peer-available").click();
  await page.locator("#peer-opt-in").uncheck();
  release();
  // Outwaits the late availability response and the withdrawal it triggers.
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(removed, 1);
  assert.equal(await page.evaluate(() => window.waitingConnects ?? 0), 0);
});
it("opting out while a dropped waiting room is listed again withdraws the new listing", async (t) => {
  const page = await fixture(t);
  await serveLiveKit(
    page,
    `window.waitingConnects=0;window.LivekitClient={RoomEvent:{Disconnected:"disconnected"},Room:class{on(_event,drop){window.dropWaitingRoom=drop}async connect(){window.waitingConnects++}async disconnect(){}}};`,
  );
  let listed = null;
  let published = 0;
  const withdrawn = [];
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  await page.route("**/api/peer/lobby", (route) =>
    route.fulfill({
      json: { available: [], requests: [], you: { availabilityId: listed } },
    }),
  );
  await page.route("**/api/peer/availability", async (route) => {
    if (route.request().method() === "DELETE") {
      const { availabilityId } = route.request().postDataJSON();
      withdrawn.push(availabilityId);
      if (availabilityId === listed) listed = null;
      return route.fulfill({ json: {} });
    }
    const availabilityId = published++ ? "second" : "first";
    listed = availabilityId;
    if (availabilityId === "second") await gate;
    return route.fulfill({
      json: { availabilityId, url: "wss://example", token: "token" },
    });
  });
  await page.goto(`${base}/peer-lobby.html`);
  await page.locator("#peer-content").waitFor({ state: "visible" });
  await page.locator("#peer-opt-in").check();
  await page.locator("#peer-available").click();
  await waitForWords(page, "#peer-presence-status", "You are visible");
  await page.evaluate(() => window.dropWaitingRoom());
  await until(() => published === 2, "the listing to be made again");
  await page.locator("#peer-opt-in").uncheck();
  await until(() => withdrawn.length === 1, "the opt-out to reach its route");
  // Outwaits the page applying that answer, which ends the old waiting room.
  await new Promise((resolve) => setTimeout(resolve, 300));
  release();
  await until(() => listed === null, "the new listing to be withdrawn");
  assert.deepEqual(withdrawn, ["first", "second"]);
  assert.equal(await page.evaluate(() => window.waitingConnects), 1);
});
it("a lobby poll during availability creation does not undo the opt-out", async (t) => {
  const page = await fixture(t);
  await pollOnDemand(page);
  let provisioning = false;
  let removed = 0;
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  let polls = 0;
  await page.route("**/api/peer/lobby", (route) => {
    polls++;
    return route.fulfill({
      json: {
        available: [],
        requests: [],
        you: { availabilityId: provisioning ? "mine" : null },
      },
    });
  });
  await page.route("**/api/peer/availability", async (route) => {
    if (route.request().method() === "DELETE") {
      removed++;
      return route.fulfill({ json: {} });
    }
    provisioning = true;
    await gate;
    return route.fulfill({
      json: { availabilityId: "mine", url: "wss://example", token: "token" },
    });
  });
  await page.goto(`${base}/peer-lobby.html`);
  await page.locator("#peer-content").waitFor({ state: "visible" });
  await page.locator("#peer-opt-in").check();
  await page.locator("#peer-available").click();
  await page.locator("#peer-opt-in").uncheck();
  const before = polls;
  await page.evaluate(() => window.poll());
  for (let wait = 0; polls === before && wait < 250; wait++)
    await new Promise((resolve) => setTimeout(resolve, 20));
  assert.ok(polls > before, "the poll never fired");
  // Outwaits the poll's response being applied to the page.
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.equal(await page.locator("#peer-opt-in").isChecked(), false);
  release();
  // Outwaits the late availability response and the withdrawal it triggers.
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(removed >= 1, true);
  assert.equal(await page.evaluate(() => window.waitingConnects ?? 0), 0);
});
it("roster join request needs both confirmations and explicit observer consent", async (t) => {
  const page = await fixture(t);
  let requested = 0,
    confirmed = 0;
  const request = {
    requestId: "r",
    fromLogin: "alice",
    toLogin: "bob",
    fromNickname: "Lucky7",
    toNickname: "Lucky7",
    status: "pending",
    confirmedByYou: false,
    confirmedByPartner: false,
    settings: { roundMinutes: 25 },
  };
  await page.route("**/api/peer/lobby", (route) =>
    route.fulfill({
      json: {
        available: [
          {
            availabilityId: "b",
            login: "bob",
            nickname: "Lucky7",
            settings: { difficulty: "easy", language: "python" },
          },
          {
            availabilityId: "c",
            login: "charlie",
            nickname: "Lucky7",
            settings: { difficulty: "easy", language: "python" },
          },
        ],
        requests: requested ? [request] : [],
        you: { availabilityId: null },
      },
    }),
  );
  await page.route("**/api/peer/pairing-requests", (route) => {
    requested++;
    assert.equal(route.request().postDataJSON().availabilityId, "b");
    return route.fulfill({ json: request });
  });
  await page.route("**/api/peer/pairing-requests/r/confirm", (route) => {
    confirmed++;
    assert.equal(route.request().postDataJSON().observerConsent, true);
    request.confirmedByYou = true;
    return route.fulfill({ json: request });
  });
  await page.goto(`${base}/peer-lobby.html`);
  await page.getByRole("button", { name: "Request to join bob" }).waitFor();
  assert.equal(await page.getByText("Lucky7", { exact: true }).count(), 2);
  assert.match(
    await page.locator("#peer-available-list").textContent(),
    /GitHub @bob/,
  );
  assert.match(
    await page.locator("#peer-available-list").textContent(),
    /GitHub @charlie/,
  );
  await page.getByRole("button", { name: "Request to join bob" }).click();
  const confirm = page.getByRole("button", {
    name: "Confirm practice with bob",
  });
  await confirm.waitFor();
  assert.equal(await confirm.isDisabled(), true);
  await page
    .getByLabel("I agree to a silent AI observer and post-session suggestions")
    .check();
  await confirm.click();
  // The route handler runs after the click resolves, so wait for its count.
  await until(() => confirmed === 1, "the confirm request to reach its route");
  assert.equal(confirmed, 1);
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
    true,
  );
  await page.screenshot({
    path: "/tmp/codetrial-reciprocal-lobby-mobile.png",
    fullPage: true,
  });
  await waitForWords(
    page,
    "#peer-requests",
    "Waiting for partner confirmation",
  );
});

it("nickname is required before roster and rejects non-alphanumeric or digit-only names", async (t) => {
  const page = await fixture(t);
  let rosterReads = 0,
    saves = 0;
  await page.route("**/api/peer/profile", (route) => {
    if (route.request().method() === "GET")
      return route.fulfill({ json: { nickname: null } });
    saves++;
    assert.equal(route.request().postDataJSON().nickname, "Lucky7");
    return route.fulfill({ json: { nickname: "Lucky7" } });
  });
  await page.route("**/api/peer/lobby", (route) => {
    rosterReads++;
    return route.fulfill({
      json: { available: [], requests: [], you: { availabilityId: null } },
    });
  });
  await page.goto(`${base}/peer-lobby.html`);
  await page.locator("#peer-profile").waitFor({ state: "visible" });
  assert.equal(rosterReads, 0);
  assert.equal(await page.locator("#peer-content").isHidden(), true);
  for (const nickname of ["1234", "Lucky 7", "Lucky_7", "🙂"]) {
    await page.locator("#peer-nickname").fill(nickname);
    await page.locator("#peer-nickname-error").evaluate((node) => {
      node.textContent = "";
    });
    await page.locator("#peer-profile-save").click();
    assert.match(
      await page.locator("#peer-nickname-error").textContent(),
      /1 to 24 English letters or digits/,
    );
    assert.equal(saves, 0, `${nickname} must not reach the server`);
    assert.equal(rosterReads, 0);
  }
  await page.locator("#peer-nickname").fill("Lucky7");
  await page.locator("#peer-profile-save").click();
  await page.locator("#peer-content").waitFor({ state: "visible" });
  await waitForWords(page, "#peer-available-list", "No partners");
  assert.ok(rosterReads > 0);
});

it("historical paired requests do not reopen completed sessions", async (t) => {
  const page = await fixture(t);
  let staleReads = 0;
  await page.route("**/api/peer/lobby", (route) =>
    route.fulfill({
      json: {
        available: [],
        you: { availabilityId: null, sessionId: null },
        requests: [
          {
            requestId: "old",
            status: "paired",
            fromLogin: "alice",
            toLogin: "bob",
            confirmedByYou: true,
            confirmedByPartner: true,
            settings: {},
            sessionId: "old-session",
          },
        ],
      },
    }),
  );
  await page.route("**/api/peer/sessions/old-session", (route) => {
    staleReads++;
    return route.fulfill({ status: 404, json: {} });
  });
  await page.goto(`${base}/peer-lobby.html`);
  await waitForWords(page, "#peer-requests", "Both participants confirmed");
  assert.equal(staleReads, 0);
  assert.equal(await page.locator("#peer-session").isHidden(), true);
});

it("waiting room reconnect obtains a fresh token with immutable settings", async (t) => {
  const page = await fixture(t);
  const proposals = [];
  let active = false;
  await serveLiveKit(
    page,
    `window.waitingRooms=[];window.LivekitClient={RoomEvent:{Disconnected:'disconnected'},Room:class{handlers=new Map();constructor(){window.waitingRooms.push(this)}on(k,f){this.handlers.set(k,f)}async connect(url,token){this.token=token}async disconnect(){this.closed=true;this.handlers.get('disconnected')?.()}}};`,
  );
  await page.route("**/api/peer/lobby", (route) =>
    route.fulfill({
      json: {
        available: [],
        requests: [],
        you: { availabilityId: active ? "mine" : null },
      },
    }),
  );
  await page.route("**/api/peer/availability", (route) => {
    if (route.request().method() === "DELETE") {
      active = false;
      return route.fulfill({ json: {} });
    }
    proposals.push(route.request().postDataJSON());
    active = true;
    return route.fulfill({
      json: {
        availabilityId: "mine",
        url: "wss://example",
        token: `token-${proposals.length}`,
      },
    });
  });
  await page.goto(`${base}/peer-lobby.html`);
  await page.locator("#peer-content").waitFor({ state: "visible" });
  await page.locator("#peer-opt-in").check();
  await page.locator("#peer-available").click();
  await page.waitForFunction(() => window.waitingRooms[0]?.token === "token-1");
  await page.evaluate(() =>
    window.waitingRooms[0].handlers.get("disconnected")(),
  );
  await page.waitForFunction(() => window.waitingRooms[1]?.token === "token-2");
  assert.equal(proposals.length, 2);
  assert.deepEqual(proposals[0], proposals[1]);
  assert.equal(await page.evaluate(() => window.waitingRooms[0].closed), true);
});

it("a match whose session fails to load is retried on the next poll", async (t) => {
  const page = await fixture(t);
  let loads = 0;
  const session = {
    sessionId: "s1",
    status: "pending",
    version: 1,
    you: { slot: 0 },
    members: [{ slot: 0, login: "alice", entered: false, ready: false }],
    currentRound: null,
  };
  await page.route("**/api/peer/lobby", (route) =>
    route.fulfill({
      json: {
        available: [],
        requests: [],
        you: { availabilityId: null, sessionId: "s1" },
      },
    }),
  );
  await page.route("**/api/peer/sessions/s1", (route) => {
    loads++;
    return loads === 1
      ? route.fulfill({ status: 500, json: { code: "database_unavailable" } })
      : route.fulfill({ json: session });
  });
  await page.clock.install();
  await page.goto(`${base}/peer-lobby.html`);
  await page.locator("#peer-content").waitFor({ state: "visible" });
  for (let tick = 0; tick < 10; tick++) {
    if (await page.locator("#peer-session").isVisible()) break;
    await page.clock.runFor(5000);
    // Yield so the poll's fetch response is handled before the next tick.
    await page.waitForTimeout(50);
  }
  assert.equal(await page.locator("#peer-session").isVisible(), true);
  assert.ok(loads >= 2);
});

it("opting out while another action is pending withdraws and stops renewing", async (t) => {
  const page = await fixture(t);
  let removed = 0;
  let renewed = 0;
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  await page.route("**/api/peer/lobby", (route) =>
    route.fulfill({
      json: {
        available: [{ availabilityId: "b", login: "bob", settings: {} }],
        requests: [],
        you: { availabilityId: removed ? null : "mine" },
      },
    }),
  );
  await page.route("**/api/peer/availability", (route) => {
    assert.equal(route.request().method(), "DELETE");
    removed++;
    return route.fulfill({ json: {} });
  });
  await page.route("**/api/peer/availability/heartbeat", (route) => {
    renewed++;
    return route.fulfill({ json: {} });
  });
  let requested = false;
  await page.route("**/api/peer/pairing-requests", async (route) => {
    requested = true;
    await gate;
    return route.fulfill({ json: {} });
  });
  await page.addInitScript(() => {
    const original = window.setInterval;
    window.setInterval = (fn, ms, ...args) =>
      ms === 15000
        ? ((window.heartbeat = fn), 9999)
        : original(fn, ms, ...args);
  });
  await page.goto(`${base}/peer-lobby.html`);
  await waitForWords(page, "#peer-presence-status", "You are visible");
  await page.evaluate(() => window.heartbeat());
  await until(() => renewed === 1, "a renewal while opted in");
  await page.getByRole("button", { name: "Request to join bob" }).click();
  await until(() => requested, "the pairing request");
  await page.locator("#peer-opt-in").uncheck();
  await page.evaluate(() => window.heartbeat());
  release();
  await until(() => removed > 0, "the withdrawal");
  await waitForWords(page, "#peer-presence-status", "Choose reciprocal mode");
  assert.equal(removed, 1);
  assert.equal(renewed, 1, "an opted-out member is not renewed");
});

for (const refusedOnce of [false, true])
  it(`an opted-out page ${refusedOnce ? "retries a refused withdrawal and then " : ""}leaves a listing made in another tab alone`, async (t) => {
    const page = await fixture(t);
    let listed = "mine";
    let deletes = 0;
    let polls = 0;
    await page.route("**/api/peer/lobby", (route) => {
      polls++;
      return route.fulfill({
        json: { available: [], requests: [], you: { availabilityId: listed } },
      });
    });
    await page.route("**/api/peer/availability", (route) => {
      if (++deletes === 1 && refusedOnce)
        return route.fulfill({ status: 503, json: {} });
      listed = null;
      return route.fulfill({ json: {} });
    });
    await pollOnDemand(page);
    await page.goto(`${base}/peer-lobby.html`);
    await waitForWords(page, "#peer-presence-status", "You are visible");
    await page.locator("#peer-opt-in").uncheck();
    await until(() => deletes === 1, "the withdrawal");
    if (refusedOnce) {
      await waitForWords(page, "#peer-presence-status", "Request failed");
      await page.evaluate(() => window.poll());
    }
    await until(() => listed === null, "the listing to be gone");
    const expected = refusedOnce ? 2 : 1;
    assert.equal(deletes, expected);
    listed = "another-tab";
    for (let round = 0; round < 3; round++) {
      const before = polls;
      await until(async () => {
        await page.evaluate(() => window.poll());
        return polls > before;
      }, "another poll");
    }
    await waitForWords(page, "#peer-presence-status", "You are visible");
    assert.equal(deletes, expected);
    assert.equal(listed, "another-tab");
  });

// The server withdraws the listing a DELETE names and no other, so every
// withdrawal has to name the one it is about: another tab can have replaced it
// before the request arrives.
it("a retried opt-out names the listing it withdraws", async (t) => {
  const page = await fixture(t);
  let listed = "mine";
  const named = [];
  await page.route("**/api/peer/lobby", (route) =>
    route.fulfill({
      json: { available: [], requests: [], you: { availabilityId: listed } },
    }),
  );
  await page.route("**/api/peer/availability", (route) => {
    named.push(route.request().postDataJSON().availabilityId);
    if (named.length === 1) return route.fulfill({ status: 503, json: {} });
    if (named.at(-1) === undefined || named.at(-1) === listed) listed = null;
    return route.fulfill({ json: {} });
  });
  await pollOnDemand(page);
  await page.goto(`${base}/peer-lobby.html`);
  await waitForWords(page, "#peer-presence-status", "You are visible");
  await page.locator("#peer-opt-in").uncheck();
  await waitForWords(page, "#peer-presence-status", "Request failed");
  await page.evaluate(() => window.poll());
  await until(() => named.length === 2, "the retry");
  assert.deepEqual(named, ["mine", "mine"]);
});
it("an opt-out during creation names the listing that was created", async (t) => {
  const page = await fixture(t);
  const named = [];
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  await page.route("**/api/peer/lobby", (route) =>
    route.fulfill({
      json: { available: [], requests: [], you: { availabilityId: null } },
    }),
  );
  await page.route("**/api/peer/availability", async (route) => {
    if (route.request().method() === "DELETE") {
      named.push(route.request().postDataJSON().availabilityId);
      return route.fulfill({ json: {} });
    }
    await gate;
    return route.fulfill({
      json: { availabilityId: "made", url: "wss://example", token: "token" },
    });
  });
  await page.goto(`${base}/peer-lobby.html`);
  await page.locator("#peer-content").waitFor({ state: "visible" });
  await page.locator("#peer-opt-in").check();
  await page.locator("#peer-available").click();
  await page.locator("#peer-opt-in").uncheck();
  release();
  await until(() => named.length > 0, "the withdrawal");
  assert.deepEqual(named, ["made"]);
});
it("a waiting room that fails to connect withdraws its own listing", async (t) => {
  const page = await fixture(t);
  const named = [];
  await serveLiveKit(
    page,
    `window.LivekitClient={Room:class{async connect(){throw new Error("no room")}async disconnect(){}}};`,
  );
  await page.route("**/api/peer/lobby", (route) =>
    route.fulfill({
      json: { available: [], requests: [], you: { availabilityId: null } },
    }),
  );
  await page.route("**/api/peer/availability", (route) => {
    if (route.request().method() === "DELETE")
      named.push(route.request().postDataJSON().availabilityId);
    return route.fulfill({
      json: { availabilityId: "made", url: "wss://example", token: "token" },
    });
  });
  await page.goto(`${base}/peer-lobby.html`);
  await page.locator("#peer-content").waitFor({ state: "visible" });
  await page.locator("#peer-opt-in").check();
  await page.locator("#peer-available").click();
  await until(() => named.length > 0, "the withdrawal");
  assert.deepEqual(named, ["made"]);
});

// A server that keeps one listing for the member, as the real one does, on a
// page whose polls run only when the test asks. `hold` keeps an answer back:
// the request has taken effect and the page has not heard.
async function lobbyPage(t, listed = null) {
  const page = await fixture(t);
  await serveLiveKit(
    page,
    `window.connects=0;window.openRooms=0;window.LivekitClient={RoomEvent:{Disconnected:"disconnected"},Room:class{on(_event,drop){window.dropWaitingRoom=drop}async connect(){window.connects++;window.openRooms++}async disconnect(){await window.closing;window.openRooms--}}};`,
  );
  const server = {
    listed,
    sessionId: null,
    made: 0,
    withdrawn: [],
    refuse: false,
    held: {},
    hold(kind) {
      let release;
      this.held[kind] = new Promise((resolve) => (release = resolve));
      return () => {
        delete this.held[kind];
        release();
      };
    },
    polls: 0,
  };
  await page.route("**/api/peer/lobby", async (route) => {
    const json = {
      available: [{ availabilityId: "b", login: "bob", settings: {} }],
      requests: [],
      you: { availabilityId: server.listed, sessionId: server.sessionId },
    };
    server.polls++;
    await server.held.poll;
    return route.fulfill({ json });
  });
  await page.route("**/api/peer/availability", async (route) => {
    if (route.request().method() === "DELETE") {
      const { availabilityId } = route.request().postDataJSON();
      server.withdrawn.push(availabilityId);
      if (server.refuse) return route.fulfill({ status: 503, json: {} });
      if (availabilityId === server.listed) server.listed = null;
      await server.held.withdrawal;
      return route.fulfill({ json: {} });
    }
    const availabilityId = `made-${++server.made}`;
    server.listed = availabilityId;
    await server.held.listing;
    return route.fulfill({
      json: { availabilityId, url: "wss://example", token: "token" },
    });
  });
  await pollOnDemand(page);
  await page.goto(`${base}/peer-lobby.html`);
  await waitForWords(
    page,
    "#peer-presence-status",
    listed ? "You are visible" : "Choose reciprocal mode",
  );
  const becomeAvailable = async () => {
    const before = await page.evaluate(() => window.connects);
    await page.locator("#peer-opt-in").check();
    await page.locator("#peer-available").click();
    return before;
  };
  const listAndConnect = async () => {
    const before = await becomeAvailable();
    await page.waitForFunction((n) => window.connects > n, before);
    await waitForWords(page, "#peer-presence-status", "You are visible");
  };
  return { page, server, becomeAvailable, listAndConnect };
}
const leavePage = (page) =>
  page.evaluate(() => dispatchEvent(new Event("pagehide")));
// Outwaits a request or a room the page should not have asked for.
const settled = () => new Promise((resolve) => setTimeout(resolve, 300));

it("leaving the page names the listing it made", async (t) => {
  const { page, server, listAndConnect } = await lobbyPage(t);
  await listAndConnect();
  await leavePage(page);
  await until(() => server.withdrawn.length === 1, "the withdrawal");
  assert.deepEqual(server.withdrawn, ["made-1"]);
});
it("leaving a page that only saw a listing spares it", async (t) => {
  const { page, server } = await lobbyPage(t, "another-tab");
  await leavePage(page);
  await settled();
  assert.deepEqual(server.withdrawn, []);
});
it("leaving an opted-out page spares a listing made in another tab", async (t) => {
  const { page, server, listAndConnect } = await lobbyPage(t);
  await listAndConnect();
  await page.locator("#peer-opt-in").uncheck();
  await waitForWords(page, "#peer-presence-status", "Choose reciprocal mode");
  server.listed = "another-tab";
  // A poll is skipped while the page still reads the lobby for the opt-out.
  await until(async () => {
    await page.evaluate(() => window.poll());
    const status = await page.locator("#peer-presence-status").textContent();
    return status.includes("You are visible");
  }, "the other tab's listing");
  await leavePage(page);
  await settled();
  assert.deepEqual(server.withdrawn, ["made-1"]);
});
// The server withdraws the member's waiting requests with the listing, and
// still does when the listing itself has lapsed.
it("a refused opt-out is retried after its listing lapsed", async (t) => {
  const { page, server, listAndConnect } = await lobbyPage(t);
  await listAndConnect();
  server.refuse = true;
  await page.locator("#peer-opt-in").uncheck();
  await waitForWords(page, "#peer-presence-status", "Request failed");
  server.refuse = false;
  server.listed = null;
  await page.evaluate(() => window.poll());
  await until(() => server.withdrawn.length === 2, "the retry");
  await waitForWords(page, "#peer-presence-status", "Choose reciprocal mode");
  await page.evaluate(() => window.poll());
  await settled();
  assert.deepEqual(server.withdrawn, ["made-1", "made-1"]);
});
it("a deferred opt-out stops saying the member is visible", async (t) => {
  const { page, server, listAndConnect } = await lobbyPage(t);
  await listAndConnect();
  let release;
  let requested = false;
  const gate = new Promise((resolve) => (release = resolve));
  await page.route("**/api/peer/pairing-requests", async (route) => {
    requested = true;
    await gate;
    return route.fulfill({ json: {} });
  });
  await page.getByRole("button", { name: "Request to join bob" }).click();
  await until(() => requested, "the pairing request");
  await page.locator("#peer-opt-in").uncheck();
  release();
  await until(() => server.withdrawn.length === 1, "the withdrawal");
  await waitForWords(page, "#peer-presence-status", "Choose reciprocal mode");
});
it("opting out and in again while relisting joins the new waiting room", async (t) => {
  const { page, server, listAndConnect } = await lobbyPage(t);
  await listAndConnect();
  const release = server.hold("listing");
  await page.evaluate(() => window.dropWaitingRoom());
  await until(() => server.made === 2, "the listing to be made again");
  await page.locator("#peer-opt-in").uncheck();
  await until(() => server.withdrawn.length === 1, "the withdrawal");
  await waitForWords(page, "#peer-presence-status", "You are visible");
  await page.locator("#peer-opt-in").check();
  release();
  await page.waitForFunction(() => window.connects === 2);
  assert.equal(server.listed, "made-2");
});
it("a dropped waiting room does not relist over the listing made since", async (t) => {
  const { page, server, becomeAvailable, listAndConnect } = await lobbyPage(t);
  await listAndConnect();
  const release = server.hold("poll");
  const before = server.polls;
  await page.evaluate(() => window.dropWaitingRoom());
  await until(() => server.polls > before, "the dropped room's read");
  await page.locator("#peer-opt-in").uncheck();
  await until(() => server.withdrawn.length === 1, "the withdrawal");
  await waitForWords(page, "#peer-presence-status", "You are visible");
  await becomeAvailable();
  await page.waitForFunction(() => window.connects === 2);
  release();
  await settled();
  assert.equal(server.made, 2);
  assert.equal(server.listed, "made-2");
});
it("a withdrawal answered late keeps the waiting room made since", async (t) => {
  const { page, server, becomeAvailable, listAndConnect } = await lobbyPage(t);
  await listAndConnect();
  const release = server.hold("withdrawal");
  await page.locator("#peer-opt-in").uncheck();
  await until(() => server.withdrawn.length === 1, "the withdrawal");
  await becomeAvailable();
  await page.waitForFunction(() => window.connects === 2);
  release();
  await settled();
  assert.equal(server.listed, "made-2");
  assert.equal(await page.evaluate(() => window.openRooms), 1);
  assert.equal(await page.locator("#peer-opt-in").isChecked(), true);
});
it("a poll asked before the listing was made keeps its waiting room", async (t) => {
  const { page, server, becomeAvailable } = await lobbyPage(t);
  const release = server.hold("poll");
  const before = server.polls;
  await page.evaluate(() => window.poll());
  await until(() => server.polls > before, "the poll");
  await becomeAvailable();
  await page.waitForFunction(() => window.connects === 1);
  release();
  await waitForWords(page, "#peer-presence-status", "You are visible");
  await settled();
  assert.equal(await page.evaluate(() => window.openRooms), 1);
  assert.equal(await page.locator("#peer-opt-in").isChecked(), true);
});
it("opting out while the old waiting room closes opens no other", async (t) => {
  const { page, server, listAndConnect } = await lobbyPage(t);
  await listAndConnect();
  await page.evaluate(() => {
    window.closing = new Promise((resolve) => (window.closeRoom = resolve));
    window.dropWaitingRoom();
  });
  await until(() => server.made === 2, "the listing to be made again");
  // The page has the new listing once it is waiting for the old room to close.
  await settled();
  await page.locator("#peer-opt-in").uncheck();
  await until(() => server.withdrawn.length === 1, "the withdrawal");
  await waitForWords(page, "#peer-presence-status", "Choose reciprocal mode");
  await page.evaluate(() => window.closeRoom());
  await settled();
  assert.equal(await page.evaluate(() => window.connects), 1);
  assert.equal(server.listed, null);
});
it("a match made while the listing is created joins no waiting room", async (t) => {
  const { page, server, becomeAvailable } = await lobbyPage(t);
  await page.route("**/api/peer/sessions/s1", (route) =>
    route.fulfill({
      json: {
        sessionId: "s1",
        status: "pending",
        version: 1,
        you: { slot: 0 },
        members: [{ slot: 0, login: "alice", entered: false, ready: false }],
        currentRound: null,
      },
    }),
  );
  const release = server.hold("listing");
  await becomeAvailable();
  await until(() => server.made === 1, "the listing");
  server.listed = null;
  server.sessionId = "s1";
  await page.evaluate(() => window.poll());
  await page.locator("#peer-session").waitFor({ state: "visible" });
  release();
  await settled();
  assert.equal(await page.evaluate(() => window.connects), 0);
});
// LiveKit reports a connection that never opened as a disconnection too, before
// it rejects the connect.
it("a waiting room that never opens is not joined again", async (t) => {
  const { page, server, becomeAvailable } = await lobbyPage(t);
  await page.evaluate(() => {
    window.LivekitClient.Room.prototype.connect = async () => {
      window.connects++;
      window.dropWaitingRoom();
      throw new Error("no room");
    };
  });
  await becomeAvailable();
  await until(() => server.withdrawn.length > 0, "the withdrawal");
  await settled();
  assert.equal(await page.evaluate(() => window.connects), 1);
  assert.equal(server.made, 1);
  assert.equal(server.listed, null);
});
// A page back from the browser's cache asks the lobby what became of its
// listing. One another tab made meanwhile is that tab's to keep.
it("a restored page leaves a listing made in another tab alone", async (t) => {
  const { page, server, listAndConnect } = await lobbyPage(t);
  await listAndConnect();
  const show = (type) =>
    page.evaluate(
      (name) =>
        dispatchEvent(new PageTransitionEvent(name, { persisted: true })),
      type,
    );
  await show("pagehide");
  server.listed = "another-tab";
  const before = server.polls;
  await show("pageshow");
  await until(() => server.polls > before, "the poll");
  await settled();
  assert.equal(server.made, 1);
  await leavePage(page);
  await settled();
  assert.deepEqual(server.withdrawn, []);
});
it("a page put away while its listing is made opens a waiting room once restored", async (t) => {
  const { page, server, becomeAvailable } = await lobbyPage(t);
  const show = (type) =>
    page.evaluate(
      (name) =>
        dispatchEvent(new PageTransitionEvent(name, { persisted: true })),
      type,
    );
  const release = server.hold("listing");
  await becomeAvailable();
  await until(() => server.made === 1, "the listing");
  await show("pagehide");
  release();
  await settled();
  assert.equal(await page.evaluate(() => window.connects), 0);
  await show("pageshow");
  await page.waitForFunction(() => window.openRooms === 1);
});
it("a listing replaced by another tab's closes its waiting room", async (t) => {
  const { page, server, listAndConnect } = await lobbyPage(t);
  await listAndConnect();
  server.listed = "another-tab";
  // A poll is skipped while an earlier one is still being applied.
  await until(async () => {
    await page.evaluate(() => window.poll());
    return page.evaluate(() => window.openRooms === 0);
  }, "the waiting room to close");
  assert.equal(server.made, 1);
  assert.deepEqual(server.withdrawn, []);
});
it("a listing whose room never opened is withdrawn until it is gone", async (t) => {
  const { page, server, becomeAvailable } = await lobbyPage(t);
  await page.evaluate(() => {
    window.LivekitClient.Room.prototype.connect = async () => {
      throw new Error("no room");
    };
  });
  server.refuse = true;
  await becomeAvailable();
  await until(() => server.withdrawn.length === 1, "the withdrawal");
  server.refuse = false;
  await page.evaluate(() => window.poll());
  await until(() => server.listed === null, "the retry");
  assert.deepEqual(server.withdrawn, ["made-1", "made-1"]);
  assert.equal(await page.locator("#peer-opt-in").isChecked(), false);
});
