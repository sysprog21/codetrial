export function resultsCopyControls(page) {
  return {
    button: page.locator("[data-copy-results]"),
    status: page.locator("[data-copy-results-status]"),
  };
}

export const copiedFeedback = (page, expected = "Copied!") =>
  page.waitForFunction(
    (expected) =>
      document.querySelector("[data-copy-results-status]").textContent ===
      expected,
    expected,
  );

export async function recordHeadingAtFocus(page) {
  const labels = await page
    .locator("#peer-results-label")
    .evaluateHandle((heading) => {
      const recorded = [];
      heading.addEventListener("focus", () =>
        recorded.push(heading.textContent),
      );
      return recorded;
    });
  return () => labels.jsonValue();
}

export async function countResultTextReads(content) {
  await content.evaluate((node) => {
    const { get } = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      "innerText",
    );
    node.textReads = 0;
    Object.defineProperty(node, "innerText", {
      get() {
        node.textReads++;
        return get.call(this);
      },
    });
  });
  return () => content.evaluate((node) => node.textReads);
}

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

// Install on a live page. A write handler can delay or reject the recorded write.
export async function stubClipboard(page, onWrite) {
  await page.evaluate((write) => {
    globalThis.copiedResults ??= [];
    navigator.clipboard.writeText = async (text) => {
      globalThis.copiedResults.push(text);
      return write?.(text);
    };
  }, onWrite);
}

// Each call to the returned function settles the next pending write.
export async function deferClipboard(page, { reject = false } = {}) {
  const pending = await page.evaluateHandle(() => []);
  const write = await pending.evaluateHandle(
    (queue) => () =>
      new Promise((resolve, reject) => queue.push({ resolve, reject })),
  );
  await stubClipboard(page, write);
  return () =>
    pending.evaluate((queue, deny) => {
      if (!queue.length) throw new Error("no clipboard write is pending");
      const next = queue.shift();
      if (deny) next.reject(new DOMException("Denied", "NotAllowedError"));
      else next.resolve();
    }, reject);
}
