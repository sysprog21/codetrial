export const REQUEST_TIMEOUT_MS = 10_000;

export async function fetchJsonWithin(url, ms = REQUEST_TIMEOUT_MS) {
  const response = await fetch(url, {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(ms),
  });
  const { ok, status } = response;
  return { ok, status, data: ok ? await response.json() : undefined };
}
