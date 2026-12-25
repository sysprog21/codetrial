/// How long a small request to this server may take, its body included. A page
/// waiting on one that is accepted and never answered would otherwise wait for
/// as long as it is open. Uploads, and requests the server holds open while it
/// works, take their own bound instead.
const SERVER_REQUEST_MS = 30_000;

export const requestDeadline = () => AbortSignal.timeout(SERVER_REQUEST_MS);

/// Each attempt at a problem or a judge: short, since the loader asks again
/// once, and the largest judge is a few tens of kilobytes.
export const REQUEST_TIMEOUT_MS = 10_000;

export async function fetchJsonWithin(url, ms = REQUEST_TIMEOUT_MS) {
  const response = await fetch(url, {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(ms),
  });
  const { ok, status } = response;
  return { ok, status, data: ok ? await response.json() : undefined };
}
