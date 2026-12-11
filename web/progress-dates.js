function localDay(value) {
  if (!value) return null;
  const parts = /^(\d{4,})-(\d{2})-(\d{2})$/.exec(value);
  if (!parts) return null;
  const [year, month, day] = parts.slice(1).map(Number);
  const date = new Date(0);
  date.setHours(0, 0, 0, 0);
  date.setFullYear(year, month - 1, day);
  return year > 0 &&
    date.getFullYear() === year &&
    date.getMonth() === month - 1 &&
    date.getDate() === day
    ? date
    : null;
}

export function progressDateRange(from, to) {
  const first = localDay(from);
  const last = localDay(to);
  if (from && !first)
    return { error: "Enter a valid From date.", invalid: "from" };
  if (to && !last) return { error: "Enter a valid To date.", invalid: "to" };
  if (first && last && first > last)
    return { error: "To must be on or after From.", invalid: "to" };
  // Advance by a calendar day, then reset the time: a midnight DST gap can
  // normalize the selected day's start to 01:00, which setDate preserves.
  last?.setDate(last.getDate() + 1);
  last?.setHours(0, 0, 0, 0);
  if (last && !Number.isFinite(last.getTime()))
    return { error: "Enter an earlier To date.", invalid: "to" };
  return {
    filters: { from: first?.getTime() ?? null, to: last?.getTime() ?? null },
    error: "",
  };
}

export function mountProgressDates({ from, to, status, onChange }) {
  let applied = { from: null, to: null };
  function syncLimits() {
    for (const [input, attribute, other] of [
      [from, "max", to],
      [to, "min", from],
    ]) {
      if (localDay(other.value)) input.setAttribute(attribute, other.value);
      else input.removeAttribute(attribute);
    }
  }
  function update(event) {
    syncLimits();
    const range = progressDateRange(from.value, to.value);
    if (event?.target === from && from.validity.rangeOverflow) {
      range.error = "From must be on or before To.";
      range.invalid = "from";
    }
    if (from.validity.badInput || to.validity.badInput) {
      range.error = "Enter a complete date.";
      range.invalid = from.validity.badInput ? "from" : "to";
    }
    for (const [key, input] of Object.entries({ from, to })) {
      const invalid = range.invalid === key;
      input.setAttribute("aria-invalid", String(invalid));
      if (invalid) input.setAttribute("aria-describedby", status.id);
      else input.removeAttribute("aria-describedby");
    }
    status.textContent = range.error
      ? `${range.error} Date changes were not applied; results use the last valid date range.`
      : "";
    if (range.error) return;
    if (range.filters.from === applied.from && range.filters.to === applied.to)
      return;
    applied = range.filters;
    onChange();
  }
  syncLimits();
  from.addEventListener("input", syncLimits);
  to.addEventListener("input", syncLimits);
  from.addEventListener("change", update);
  to.addEventListener("change", update);
  // Native date segments can become completely empty without another input
  // or change event. Leaving the control commits that final validity state.
  from.addEventListener("blur", update);
  to.addEventListener("blur", update);
  return () => applied;
}
