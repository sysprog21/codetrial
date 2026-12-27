/// How long a small request to this server may take, its body included. A page
/// waiting on one that is accepted and never answered would otherwise wait for
/// as long as it is open. Uploads, and requests the server holds open while it
/// works, take their own bound instead.
const SERVER_REQUEST_MS = 30_000;

export const requestDeadline = () => AbortSignal.timeout(SERVER_REQUEST_MS);

/// For `GET /api/reports`, which sends the whole account history, up to 75 MiB.
/// The lobby keeps the short bound below: Start waits for its answer there.
export const reportsDeadline = () => AbortSignal.timeout(300_000);

/// Each attempt at a problem or a judge: short, since the loader asks again
/// once, and the largest judge is a few tens of kilobytes. Also the small calls
/// a control or a report on screen waits for, which are not asked again:
/// sign-in and out, saving, listing and deleting reports, the optional maps.
export const REQUEST_TIMEOUT_MS = 10_000;

export async function fetchJsonWithin(url, ms = REQUEST_TIMEOUT_MS) {
  const response = await fetch(url, {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(ms),
  });
  const { ok, status } = response;
  return { ok, status, data: ok ? await response.json() : undefined };
}

/// What `work` resolves to, or null once it fails or `ms` have passed. Only
/// this wait is bounded: the work goes on for whoever else needs it.
export async function within(work, ms) {
  let timer;
  try {
    return await Promise.race([
      work.catch(() => null),
      new Promise((resolve) => {
        timer = setTimeout(() => resolve(null), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
