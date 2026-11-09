// Results and final code use different buttons but share a clipboard.
const activeWrites = new WeakMap();

export function mountCopyButton(
  button,
  status,
  getText,
  failureMessage,
  clipboard,
) {
  let pendingRevision = null;
  let revision = 0;
  let reset;
  button.addEventListener("click", async () => {
    if (pendingRevision === revision) return;
    const text = getText();
    if (text === null) return;
    const copiedRevision = revision;
    pendingRevision = copiedRevision;
    clearTimeout(reset);
    button.setAttribute("aria-disabled", "true");
    status.textContent = "Copying...";
    try {
      // Accept a new click immediately, but never overlap clipboard writes.
      while (activeWrites.has(clipboard)) {
        try {
          await activeWrites.get(clipboard);
        } catch {
          // An earlier denial does not decide this request.
        }
        if (copiedRevision !== revision) return;
      }
      const activeWrite = clipboard.writeText(text);
      activeWrites.set(clipboard, activeWrite);
      try {
        await activeWrite;
      } finally {
        activeWrites.delete(clipboard);
      }
      if (copiedRevision !== revision) return;
      status.textContent = "Copied!";
      reset = setTimeout(() => {
        status.textContent = "";
      }, 2000);
    } catch {
      if (copiedRevision === revision) status.textContent = failureMessage;
    } finally {
      if (pendingRevision === copiedRevision) {
        pendingRevision = null;
        button.removeAttribute("aria-disabled");
      }
    }
  });
  return () => {
    revision++;
    button.removeAttribute("aria-disabled");
    clearTimeout(reset);
    status.textContent = "";
  };
}
