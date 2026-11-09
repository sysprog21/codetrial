/// Wires `button` to copy `getText()` and report progress in `status`. A
/// `null` from `getText` skips the click. Returns an invalidate function: it
/// drops the feedback of any write still pending, but not the write itself.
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
      // WebKit needs the write inside the click and supersedes pending writes.
      // Revisions guard feedback only. A host that commits older writes last
      // cannot be corrected here without another user gesture.
      await clipboard.writeText(text);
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
