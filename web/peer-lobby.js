import { mountPeerPresence } from "./peer-presence.js";
import {
  INVITE_STORAGE_KEY,
  peerApi,
  normalizePeerNickname,
  sessionAddress,
} from "./peer-lib.js";
import { readStored, storageArea, writeStored } from "./audio-output.js";
const byId = (id) => document.getElementById(id);
const status = byId("peer-status");
let state = null;
let polling = false;
// Whether the status line holds a poll's failure, which the next poll that
// works clears. Any other words are not the poll's to clear.
let pollFailed = false;
function say(text, fromPoll = false) {
  status.textContent = text;
  pollFailed = fromPoll;
}
let busy = false;
let timer;
let presence;
let audioAvailable = false;
let signedInAccount;
let nickname;
function updateAvailability(active) {
  for (const control of byId("peer-create").elements) control.disabled = active;
  byId("peer-available").disabled = active || !byId("peer-opt-in").checked;
  byId("peer-save-audio").disabled = active || !audioAvailable;
}
// Read once, through `storageArea`: at module scope a blocked `sessionStorage`
// would otherwise stop the whole page from loading.
const tabStorage = storageArea("sessionStorage");
const tabStorageBlocked = !tabStorage;
// A full site-data block refuses the session cookie too, so there is no join
// to protect by keeping an invite token in the address bar or across sign-in.
const SITE_DATA_NEEDED =
  "Peer practice needs site data, which this browser is blocking for this site. Allow site data for this site, then reload this page.";
const SITE_DATA_NEEDED_INVITE =
  "Peer practice needs site data, which this browser is blocking for this site. Allow site data for this site, then open the invite link again.";
const requested = new URLSearchParams(location.search).get("session");
const fragment = new URLSearchParams(location.hash.slice(1));
// Always clear the invite hash. The write is made and read back here rather
// than through writeStored, which swallows a refusal, so a refused write is
// known and the page asks for the invite link again instead of running init.
let inviteUnstored = false;
if (fragment.has("invite")) {
  const token = fragment.get("invite");
  let stored = false;
  if (tabStorage) {
    try {
      tabStorage.setItem(INVITE_STORAGE_KEY, token);
      stored = tabStorage.getItem(INVITE_STORAGE_KEY) === token;
    } catch {
      // Getter answered; the write did not.
    }
  }
  if (!stored) inviteUnstored = true;
  history.replaceState(null, "", location.pathname + location.search);
}
const base = () => `/api/peer/sessions/${encodeURIComponent(state.sessionId)}`;
const STATUS_TEXT = {
  pending: "Waiting for you both to enter and get ready.",
  lobby: "Waiting for you both to enter and get ready.",
  active: "Practice in progress.",
  finalizing: "Finishing up.",
  complete: "Practice complete.",
  cancelled: "This practice was cancelled.",
};
function render(next) {
  state = next;
  const appearing = byId("peer-session").hidden;
  byId("peer-session").hidden = false;
  byId("peer-members").textContent =
    next.members
      .map(
        (member) =>
          `${memberLabel(member)}${member.entered ? " · entered" : ""}${member.ready ? " · ready" : ""}`,
      )
      .join(" and ") || "Waiting for your partner";
  byId("peer-session-status").textContent =
    STATUS_TEXT[next.status] ?? next.status;
  const mine = next.members.find((member) => member.slot === next.you.slot);
  byId("peer-enter").disabled = Boolean(mine?.entered);
  byId("peer-leave").disabled = !mine?.entered;
  byId("peer-open-interview").hidden = next.members.length !== 2;
  byId("peer-open-interview").href =
    `/peer-interview?session=${encodeURIComponent(next.sessionId)}`;
  byId("peer-open-interview").textContent = next.currentRound
    ? "Open interview"
    : "Connect audio and get ready";
  byId("peer-invite").hidden =
    next.you.slot !== 0 ||
    next.members.length !== 1 ||
    next.status !== "pending";
  byId("peer-copy").disabled = !byId("peer-invite-link").value;
  if (next.inviteToken) showInvite(next.inviteToken);
  // A pairing that completes while the person is reading the list is announced
  // and brought into view, rather than appearing silently at the bottom.
  if (appearing) {
    const title = byId("session-title");
    title.tabIndex = -1;
    title.focus();
  }
}
function showInvite(token) {
  byId("peer-invite").hidden = false;
  byId("peer-copy").disabled = false;
  byId("peer-invite-link").value =
    `${location.origin}/peer-lobby#invite=${encodeURIComponent(token)}`;
}
const memberLabel = ({ nickname, login }) =>
  nickname ? `${nickname} (@${login})` : login;
const showSessionAddress = (id) =>
  history.replaceState(null, "", sessionAddress(id));
const signedInAs = () => `${nickname} · GitHub @${signedInAccount.user.login}`;
async function refresh() {
  if (listFailed) void listSessions();
  if (!state || polling || busy) return;
  polling = true;
  const asked = state;
  try {
    const next = await peerApi(base());
    // A match or an action that finished meanwhile already drew a newer
    // answer, perhaps of another session; this one would undo it.
    if (state === asked) render(next);
    if (pollFailed) say(signedInAs());
  } catch (error) {
    if (state === asked) say(error.message, true);
  } finally {
    polling = false;
  }
}
async function act(action) {
  if (busy) return;
  busy = true;
  try {
    await action();
    say("Session updated.");
  } catch (error) {
    say(error.message);
  } finally {
    busy = false;
  }
}
for (const action of ["enter", "leave", "cancel"]) {
  byId(`peer-${action}`).addEventListener("click", () =>
    act(async () => {
      const answer = await peerApi(`${base()}/${action}`, {
        expectedVersion: state.version,
      });
      render(answer.sessionId ? answer : await peerApi(base()));
    }),
  );
}
byId("peer-create").addEventListener("submit", (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const available = event.submitter?.value === "available";
  void act(async () => {
    const data = Object.fromEntries(new FormData(form));
    data.saveTranscript = byId("peer-save-transcript").checked;
    data.saveAudio = audioAvailable && byId("peer-save-audio").checked;
    data.roundMinutes = Number(data.roundMinutes);
    data.interviewerFirst = Number(data.interviewerFirst);
    if (available) {
      await presence.enter(data);
      return;
    }
    render(await peerApi("/api/peer/sessions", data));
    showSessionAddress(state.sessionId);
    void listSessions();
  });
});
byId("peer-copy").addEventListener("click", () =>
  act(async () => {
    await navigator.clipboard.writeText(byId("peer-invite-link").value);
  }),
);
byId("peer-regenerate").addEventListener("click", () =>
  act(async () => {
    const answer = await peerApi(`${base()}/invite`, {
      expectedVersion: state.version,
    });
    render(answer);
  }),
);
byId("peer-revoke").addEventListener("click", () =>
  act(async () => {
    const answer = await peerApi(
      `${base()}/invite`,
      { expectedVersion: state.version },
      "DELETE",
    );
    byId("peer-invite-link").value = "";
    render(answer);
  }),
);
let listRead = 0;
let listFailed = false;
// The list is a side view, so it never fails or holds up what asked for it:
// its card says that it could not be loaded, and the next poll retries. A
// refusal, such as an expired sign-in, stays until the member acts on it, so
// the card shows its reason and nothing asks again.
async function listSessions() {
  const read = ++listRead;
  listFailed = false;
  let failure = null;
  const answer = await peerApi("/api/peer/sessions").catch((error) => {
    failure = error;
  });
  // A later read has the newer answer.
  if (read !== listRead) return;
  const status = failure?.status;
  listFailed =
    Boolean(failure) &&
    (!status || status === 408 || status === 429 || status >= 500);
  const line = byId("peer-list-status");
  const words = listFailed
    ? "Your sessions could not be loaded. Trying again."
    : (failure?.message ?? "");
  // Written again on each retry, the same words would be announced again.
  if (line.textContent !== words) line.textContent = words;
  if (!answer) return;
  const list = byId("peer-session-list");
  // The poll can rebuild the list under a member who has tabbed into it.
  const active = document.activeElement;
  const focused = list.contains(active) && active.href;
  list.replaceChildren();
  for (const session of answer.sessions) {
    const item = document.createElement("li");
    const link = document.createElement("a");
    link.href = sessionAddress(session.sessionId);
    link.textContent = `${session.status} · ${session.members?.map(memberLabel).join(" and ") ?? session.sessionId}`;
    item.append(link);
    list.append(item);
    if (link.href === focused) link.focus();
  }
  if (focused && !list.contains(document.activeElement)) {
    const title = byId("peer-list-title");
    title.tabIndex = -1;
    title.focus();
  }
  if (!list.children.length)
    list.textContent = "No sessions yet. Become available or join a partner.";
}
async function init() {
  const account = await peerApi("/api/session");
  if (!account.signedIn) {
    byId("peer-signin").hidden = false;
    if (readStored(INVITE_STORAGE_KEY, tabStorage))
      location.assign("/api/login?next=peer-join");
    say("Sign in with GitHub to practice with a partner.");
    return;
  }
  if (!account.peerEnabled) {
    say("Peer practice is not enabled on this server.");
    return;
  }
  if (!account.identityVerified) {
    byId("peer-signin").hidden = false;
    say("Verify your identity by signing in with GitHub OAuth.");
    return;
  }
  signedInAccount = account;
  if (account.peerMaxRoundMinutes)
    document.querySelector('[name="roundMinutes"]').max =
      account.peerMaxRoundMinutes;
  const profile = await peerApi("/api/peer/profile");
  if (!normalizePeerNickname(profile.nickname)) {
    byId("peer-profile").hidden = false;
    byId("peer-nickname").focus();
    say(`Signed in as ${account.user.login}`);
    return;
  }
  nickname = profile.nickname;
  await enterReciprocalMode(account);
}
async function enterReciprocalMode(account) {
  byId("peer-profile").hidden = true;
  audioAvailable = account.peerAudioAvailable === true;
  byId("peer-save-audio").disabled = !audioAvailable;
  byId("peer-audio-availability").textContent = audioAvailable
    ? "Audio is saved only after both partners explicitly agree."
    : "Audio saving is unavailable on this server.";
  byId("peer-content").hidden = false;
  presence = mountPeerPresence({
    nodes: {
      optIn: byId("peer-opt-in"),
      roster: byId("peer-available-list"),
      requests: byId("peer-requests"),
      status: byId("peer-presence-status"),
      login: account.user.login,
    },
    sdk: window.LivekitClient,
    onAvailabilityChanged: updateAvailability,
    async onMatch(sessionId) {
      render(
        await peerApi(`/api/peer/sessions/${encodeURIComponent(sessionId)}`),
      );
      showSessionAddress(sessionId);
      void listSessions();
    },
  });
  presence.start();
  say(signedInAs());
  // Polling starts first, so one stale link or failed list read does not leave
  // the page without updates.
  clearInterval(timer);
  timer = setInterval(() => void refresh(), 5000);
  const invite = readStored(INVITE_STORAGE_KEY, tabStorage);
  try {
    if (invite) {
      try {
        render(await peerApi("/api/peer/invites/accept", { token: invite }));
      } catch (error) {
        // A rejected invitation never becomes valid, so a reload must not retry it.
        if (error.code === "invite_unavailable")
          writeStored(INVITE_STORAGE_KEY, "", tabStorage);
        throw error;
      }
      writeStored(INVITE_STORAGE_KEY, "", tabStorage);
      showSessionAddress(state.sessionId);
    } else if (requested)
      render(
        await peerApi(`/api/peer/sessions/${encodeURIComponent(requested)}`),
      );
  } catch (error) {
    say(error.message);
  }
  await listSessions();
}
byId("peer-profile-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const chosen = normalizePeerNickname(byId("peer-nickname").value);
  if (!chosen) {
    byId("peer-nickname-error").textContent =
      "Use 1 to 24 English letters or digits, including at least one letter.";
    byId("peer-nickname").focus();
    return;
  }
  byId("peer-profile-save").disabled = true;
  void (async () => {
    const profile = await peerApi(
      "/api/peer/profile",
      { nickname: chosen },
      "PUT",
    );
    nickname = profile.nickname;
    await enterReciprocalMode(signedInAccount);
  })()
    .catch((error) => {
      byId("peer-nickname-error").textContent = error.message;
      say(error.message);
    })
    .finally(() => {
      byId("peer-profile-save").disabled = false;
    });
});
window.addEventListener("pagehide", (event) => {
  clearInterval(timer);
  void presence?.stop({ persisted: event.persisted });
});
window.addEventListener("pageshow", (event) => {
  if (!event.persisted || !presence) return;
  presence.start();
  void refresh();
  void listSessions();
  clearInterval(timer);
  timer = setInterval(() => void refresh(), 5000);
});
if (tabStorageBlocked || inviteUnstored) {
  say(inviteUnstored ? SITE_DATA_NEEDED_INVITE : SITE_DATA_NEEDED);
} else {
  void init().catch((error) => {
    say(error.message);
  });
}
