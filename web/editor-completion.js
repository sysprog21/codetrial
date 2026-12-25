import { isModifierKey } from "./editor.js";
import { IDENTIFIER_PART, IDENTIFIER_START } from "./identifiers.js";

const word = new RegExp(
  `(?<!${IDENTIFIER_PART.source})${IDENTIFIER_START.source}${IDENTIFIER_PART.source}*`,
  "gu",
);
const MAX_COMPLETIONS = 50;

export function completionCandidates(value, start, end = start) {
  if (start !== end) return null;
  const words = Array.from(value.matchAll(word));
  const prefix = words.find((match) => match.index + match[0].length === start);
  if (!prefix) return null;
  const names = [...new Set(words.map((match) => match[0]))]
    .filter((name) => name !== prefix[0] && name.startsWith(prefix[0]))
    .sort();
  return names.length ? { start: prefix.index, end: start, names } : null;
}

export function isCompletionShortcut(event) {
  // Option+/ produces a division sign on the macOS US layout.
  return (
    event.altKey &&
    !event.ctrlKey &&
    !event.metaKey &&
    (event.key === "/" || (event.key === "\u00f7" && event.code === "Slash"))
  );
}

export function mountEditorCompletion(
  editor,
  list,
  status,
  applyEdit,
  onKeyHandled,
) {
  let current = null;
  let selected = 0;
  let composing = false;
  let closingEscape = false;
  let announcementFrame = null;

  function takeKey(event) {
    event.preventDefault();
    event.stopImmediatePropagation();
    onKeyHandled();
  }

  function dismiss() {
    if (announcementFrame !== null) {
      cancelAnimationFrame(announcementFrame);
      announcementFrame = null;
    }
    if (!current && list.hidden && !status.textContent) return;
    current = null;
    list.hidden = true;
    list.replaceChildren();
    editor.removeAttribute("aria-activedescendant");
    status.textContent = "";
  }

  function announce(message) {
    const { value, selectionStart, selectionEnd } = editor;
    announcementFrame = requestAnimationFrame(() => {
      announcementFrame = null;
      if (
        !editor.disabled &&
        !editor.readOnly &&
        !composing &&
        editor.value === value &&
        editor.selectionStart === selectionStart &&
        editor.selectionEnd === selectionEnd
      )
        status.textContent = message;
    });
  }

  function valid() {
    return (
      current &&
      !editor.disabled &&
      !editor.readOnly &&
      !composing &&
      editor.value === current.value &&
      editor.selectionStart === current.end &&
      editor.selectionEnd === current.end
    );
  }

  function select(index) {
    selected = index;
    Array.from(list.children).forEach((node, i) =>
      node.setAttribute("aria-selected", String(i === selected)),
    );
    const option = list.children[selected];
    editor.setAttribute("aria-activedescendant", option.id);
    if (option.offsetTop < list.scrollTop) list.scrollTop = option.offsetTop;
    else if (
      option.offsetTop + option.offsetHeight >
      list.scrollTop + list.clientHeight
    )
      list.scrollTop =
        option.offsetTop + option.offsetHeight - list.clientHeight;
  }

  function accept() {
    const { value, start, end, names } = current;
    const name = names[selected];
    dismiss();
    applyEdit({
      value: value.slice(0, start) + name + value.slice(end),
      start: start + name.length,
      end: start + name.length,
    });
  }

  function position() {
    // A textarea exposes selection offsets but no caret rectangle. Match its
    // text metrics in a temporary mirror, including wrapping and tab stops.
    const style = getComputedStyle(editor);
    const mirror = document.createElement("div");
    mirror.className = "editor-completion-mirror";
    for (const property of [
      "font",
      "letterSpacing",
      "lineHeight",
      "padding",
      "tabSize",
      "whiteSpace",
      "overflowWrap",
      "wordBreak",
    ])
      mirror.style[property] = style[property];
    mirror.style.width = `${editor.clientWidth}px`;
    mirror.textContent = editor.value.slice(0, editor.selectionStart);
    const caret = document.createElement("span");
    caret.textContent = editor.value.slice(editor.selectionStart) || "\u200b";
    mirror.append(caret);
    editor.parentNode.append(mirror);
    const x = editor.offsetLeft + caret.offsetLeft - editor.scrollLeft;
    const y = editor.offsetTop + caret.offsetTop - editor.scrollTop;
    mirror.remove();
    const line = parseFloat(style.lineHeight);
    const bottom = editor.offsetTop + editor.clientHeight;
    const above = Math.max(0, y - editor.offsetTop);
    const below = Math.max(0, bottom - y - line);
    const down = below >= above;
    const room = down ? below : above;
    list.style.maxHeight = "";
    if (list.offsetHeight > room)
      list.style.maxHeight = `${Math.floor(room)}px`;
    if (list.offsetHeight > room) {
      dismiss();
      return;
    }
    const top = down ? y + line : y - list.offsetHeight;
    list.style.top = `${Math.max(editor.offsetTop, Math.min(top, bottom - list.offsetHeight))}px`;
    list.style.left = `${Math.max(editor.offsetLeft, Math.min(x, editor.offsetLeft + editor.clientWidth - list.offsetWidth))}px`;
  }

  function open() {
    dismiss();
    if (editor.disabled || editor.readOnly) return;
    const matches = completionCandidates(
      editor.value,
      editor.selectionStart,
      editor.selectionEnd,
    );
    if (!matches) {
      announce("No matching names.");
      return;
    }
    const names = matches.names.slice(0, MAX_COMPLETIONS);
    current = { ...matches, names, value: editor.value };
    for (const [index, name] of names.entries()) {
      const option = document.createElement("li");
      option.id = `${list.id}-${index}`;
      option.setAttribute("role", "option");
      option.textContent = name;
      list.append(option);
    }
    list.hidden = false;
    select(0);
    position();
    if (!current) return;
    const count =
      names.length < matches.names.length
        ? `Showing first ${names.length} of ${matches.names.length} matching names.`
        : `${names.length} matching names.`;
    announce(
      `${count} Use Up and Down to select, Enter to complete, Escape to dismiss.`,
    );
  }

  editor.addEventListener(
    "keydown",
    (event) => {
      if (composing || event.isComposing || event.keyCode === 229) {
        dismiss();
        return;
      }
      if (closingEscape && event.key === "Escape" && event.repeat) {
        takeKey(event);
        return;
      }
      if (isCompletionShortcut(event) && !editor.readOnly && !editor.disabled) {
        takeKey(event);
        if (!event.repeat) open();
        return;
      }
      if (!valid()) {
        dismiss();
        return;
      }
      const plain =
        !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey;
      if (
        plain &&
        ["ArrowDown", "ArrowUp", "Enter", "Escape"].includes(event.key)
      ) {
        takeKey(event);
        if (event.key === "Escape") {
          closingEscape = true;
          dismiss();
        } else if (event.key === "Enter") {
          accept();
        } else {
          select(
            (selected +
              (event.key === "ArrowDown" ? 1 : -1) +
              current.names.length) %
              current.names.length,
          );
        }
      } else if (!isModifierKey(event)) {
        dismiss();
      }
    },
    true,
  );
  for (const type of ["pointerdown", "click"])
    list.addEventListener(type, (event) => {
      if (event.button !== 0 || !valid()) return;
      const option = event.target.closest('[role="option"]');
      if (!option) return;
      event.preventDefault();
      if (type === "pointerdown") return;
      onKeyHandled();
      select(Array.from(list.children).indexOf(option));
      accept();
    });
  for (const type of ["input", "blur", "pointerdown", "scroll"])
    editor.addEventListener(type, dismiss);
  for (const type of ["keyup", "blur"])
    editor.addEventListener(type, (event) => {
      if (event.type === "blur" || event.key === "Escape")
        closingEscape = false;
    });
  const selectionChanged = () => {
    if (current && !valid()) dismiss();
  };
  editor.addEventListener("select", selectionChanged);
  document.addEventListener("selectionchange", selectionChanged);
  new ResizeObserver(dismiss).observe(editor);
  editor.addEventListener("compositionstart", () => {
    composing = true;
    dismiss();
  });
  editor.addEventListener("compositionend", () => {
    composing = false;
  });
  new MutationObserver(() => {
    if (editor.disabled || editor.readOnly) dismiss();
  }).observe(editor, {
    attributes: true,
    attributeFilter: ["readonly", "disabled"],
  });
  return { dismiss };
}
