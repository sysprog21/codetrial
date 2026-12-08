import {
  doctorModelOptions,
  documentModelItems,
  documentNotice,
  readDocument,
} from "./document-model.js";
import { showResumeDoctor } from "./resume-doctor-view.js";

export function mountDocumentReview(root, documentRecipients, onRanked) {
  const resumeDoctor = {
    panel: root.querySelector("#resume-doctor"),
    group: root.querySelector("#resume-doctor-group"),
    summary: root.querySelector("#resume-doctor-summary"),
    findings: root.querySelector("#resume-doctor-findings"),
  };

  const documentSources = { jd: null, resume: null };
  const documentRequests = new Map();
  const documentActions = [
    { kind: "jd", operation: "jd_snippets", excerpt: "The job requirements" },
    {
      kind: "resume",
      operation: "resume_snippets",
      excerpt: "Work experience, project, and award items",
    },
    {
      kind: "resume",
      operation: "doctor",
      excerpt:
        "Items needed for wording, quantified results, and unfamiliar section headings",
    },
  ].flatMap((action) => {
    const recipientNotice = documentNotice(documentRecipients, action.excerpt);
    if (!recipientNotice) return [];
    const panel = root.querySelector(`#document-model-${action.operation}`);
    const button = panel.querySelector("button");
    const notice = panel.querySelector(".document-model-notice");
    const status = panel.querySelector('[role="status"]');
    notice.textContent = recipientNotice;
    const control = { ...action, panel, button, status };
    button.addEventListener("click", () => requestDocumentReview(control));
    return [control];
  });

  let resumeGroup;
  let resumeModelOptions = {};
  resumeDoctor.group.addEventListener("change", () => {
    resumeGroup = resumeDoctor.group.value || undefined;
    renderResumeDoctor();
  });

  function renderResumeDoctor() {
    showResumeDoctor(resumeDoctor, documentSources.resume?.resume, {
      ...resumeModelOptions,
      group: resumeGroup,
    });
  }

  function setDocument(kind, source = null) {
    if (kind === "resume") {
      resumeGroup = undefined;
      resumeModelOptions = {};
    }
    documentSources[kind] = source;
    for (const action of documentActions.filter((item) => item.kind === kind)) {
      const pending = documentRequests.get(action.operation);
      if (pending) {
        pending.abort();
        documentRequests.delete(action.operation);
      }
      action.button.disabled = false;
      action.status.textContent = "";
      action.panel.hidden =
        !source || !documentModelItems(source, action.operation).length;
    }
    if (kind === "resume") renderResumeDoctor();
  }

  async function requestDocumentReview({ kind, operation, button, status }) {
    const source = documentSources[kind];
    if (!source || documentRequests.has(operation)) return;
    const items = documentModelItems(source, operation);
    if (!items.length) return;
    const controller = new AbortController();
    documentRequests.set(operation, controller);
    button.disabled = true;
    status.textContent = "Waiting for model review...";
    try {
      const result = await readDocument(
        operation,
        items,
        documentRecipients,
        controller.signal,
      );
      if (controller.signal.aborted) return;
      if (operation === "doctor") {
        resumeModelOptions = doctorModelOptions(result, items);
        renderResumeDoctor();
        status.textContent = "Model review complete.";
      } else {
        onRanked(kind, items, result.ids);
        status.textContent = result.ids.length
          ? "Model review complete. Choose the snippets to share."
          : "The model found no additional snippets. Local choices are still available.";
      }
    } catch (error) {
      if (!controller.signal.aborted) status.textContent = error.message;
    } finally {
      if (!controller.signal.aborted) {
        documentRequests.delete(operation);
        button.disabled = false;
      }
    }
  }

  return setDocument;
}
