import { clamp } from "./lib.js";

function pageEnd(count, page, limit) {
  return count - (page - 1) * limit;
}

export function mountAttemptPagination({
  controls,
  heading,
  history,
  size,
  previous,
  next,
  status,
  announcement,
  render,
}) {
  let page = 1;
  let pages = 0;
  let disabled = false;
  let firstAttemptId = null;

  function syncDisabled() {
    size.disabled = disabled;
    previous.disabled = disabled || page === 1;
    next.disabled = disabled || page >= pages;
  }

  function go(to) {
    page = to;
    render();
    if (!controls.hidden) announcement.textContent = status.textContent;
  }

  size.addEventListener("change", () => go(1));
  previous.addEventListener("click", () => go(page - 1));
  next.addEventListener("click", () => go(page + 1));

  return {
    position() {
      return { page, limit: Number(size.value), firstAttemptId };
    },
    restore(
      { page: savedPage, limit, firstAttemptId: savedFirstId },
      attempts,
    ) {
      if (
        !Number.isSafeInteger(savedPage) ||
        savedPage < 1 ||
        !Array.from(size.options).some(
          (option) => Number(option.value) === limit,
        ) ||
        !savedFirstId ||
        attempts[pageEnd(attempts.length, savedPage, limit) - 1]?.id !==
          savedFirstId
      )
        return false;
      size.value = String(limit);
      page = savedPage;
      return true;
    },
    reset() {
      page = 1;
    },
    setDisabled(value) {
      disabled = value;
      syncDisabled();
    },
    hasMultiplePages() {
      return pages > 1;
    },
    items(attempts, targetId) {
      const focused = document.activeElement;
      const count = attempts.length;
      const limit = Number(size.value);
      if (targetId) {
        const index = attempts.findLastIndex(
          (attempt) => attempt.id === targetId,
        );
        if (index >= 0) page = Math.floor((count - 1 - index) / limit) + 1;
      }
      pages = Math.ceil(count / limit);
      // Keep the controls available when the list exceeds the smallest page
      // size, even if the chosen size fits every attempt on one page.
      const controlsHidden = count <= Number(size.options[0].value);
      page = clamp(page, 1, Math.max(pages, 1));
      // Set boundary states first so the destination can receive focus.
      controls.hidden = controlsHidden;
      syncDisabled();
      if (
        focused &&
        (history.contains(focused) ||
          (controlsHidden && controls.contains(focused)))
      ) {
        heading.focus();
      } else if (focused === previous && page === 1) {
        (page < pages ? next : size).focus();
      } else if (focused === next && page === pages) {
        (page > 1 ? previous : size).focus();
      }
      status.textContent = count ? `Page ${page} of ${pages}` : "";
      history.start = (page - 1) * limit + 1;
      const end = pageEnd(count, page, limit);
      const visible = attempts.slice(Math.max(0, end - limit), end).reverse();
      firstAttemptId = visible[0]?.id ?? null;
      return visible;
    },
  };
}
