export async function recordClipboard(page, { missing = false } = {}) {
  await page.addInitScript((missing) => {
    globalThis.copiedResults = [];
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: missing
        ? undefined
        : { writeText: async (text) => globalThis.copiedResults.push(text) },
    });
  }, missing);
}

export async function denyClipboard(page) {
  const restore = await page.evaluateHandle(() => {
    const clipboard = navigator.clipboard;
    const original = clipboard.writeText;
    clipboard.writeText = async () => {
      throw new DOMException("Denied", "NotAllowedError");
    };
    return () => {
      clipboard.writeText = original;
    };
  });
  return () => restore.evaluate((reset) => reset());
}

// Each call to the returned function settles the next pending write.
export async function deferClipboard(page, { reject = false } = {}) {
  const settle = await page.evaluateHandle((deny) => {
    const pending = [];
    navigator.clipboard.writeText = (text) => {
      globalThis.copiedResults.push(text);
      return new Promise((resolve, rejectWrite) => {
        pending.push(() => {
          if (deny) rejectWrite(new DOMException("Denied", "NotAllowedError"));
          else resolve();
        });
      });
    };
    return () => pending.shift()();
  }, reject);
  return () => settle.evaluate((finish) => finish());
}
