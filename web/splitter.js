import { readStored, writeStored } from "./audio-output.js";
import { clamp } from "./lib.js";

/// One arrow key press, in CSS pixels: a rem at the default root size, so a
/// sidebar steps by about two characters of its own text.
const KEY_STEP_PX = 16;

/// What differs between a divider that moves sideways and one that moves up
/// and down. The keys are named for the direction the divider travels.
const AXES = {
  x: {
    client: "clientX",
    extent: "width",
    back: "ArrowLeft",
    forward: "ArrowRight",
  },
  y: {
    client: "clientY",
    extent: "height",
    back: "ArrowUp",
    forward: "ArrowDown",
  },
};

/// A whole pixel inside the bounds. `min` wins when a window is too small to
/// honour both, because the pane that shrinks past its minimum is the one the
/// candidate is resizing and the other can still scroll.
export function clampSize(size, { min, max }) {
  return Math.round(clamp(size, min, max));
}

/// The pane's size after the divider has travelled `delta` pixels forward
/// (right, or down). A pane after the divider shrinks as the divider advances.
export function movedSize(size, delta, side) {
  return side === "after" ? size - delta : size + delta;
}

/// The size a key press asks for, or `null` for a key that does not move the
/// divider. Home and End go to the two bounds, as the ARIA window splitter
/// pattern has them.
export function keyedSize(key, axis, side, size, bounds, step = KEY_STEP_PX) {
  const { back, forward } = AXES[axis];
  if (key === "Home") return bounds.min;
  if (key === "End") return bounds.max;
  if (key !== back && key !== forward) return null;
  const delta = key === forward ? step : -step;
  return clampSize(movedSize(size, delta, side), bounds);
}

/// The saved size, or `null` when there is none worth applying: nothing
/// stored, storage blocked, or a value that is not a positive length.
export function storedSize(key, storage) {
  const size = Number.parseInt(readStored(key, storage) ?? "", 10);
  return size > 0 ? size : null;
}

/// Makes `handle` a divider that resizes `pane` along `axis`.
///
/// `pane` is the element being sized and `side` says whether it sits before or
/// after the divider. The size reaches the layout as a pixel length in the
/// custom property `property` on `target`, so the stylesheet decides what the
/// length means and what applies while there is none. `bounds()` answers
/// `{ min, max }` in pixels for the window as it is now. Elements in
/// `resizeTargets` can change that room without resizing the window, so they
/// trigger the same reclamping when their boxes change. Call the returned
/// function when a layout switch hides the divider or brings it back.
///
/// A pane with its own layout can supply `applySize(pixels, limits)` instead
/// of a CSS property. It receives null for automatic sizing and can return
/// { min, now } to announce when collapsed. `onResize` runs only for a new
/// pointer or keyboard choice, never for a layout refresh. Omit `storageKey`
/// to keep that choice local to this page.
///
/// By default arrows move 16px, Enter and double-click reset the pane, and
/// pointer moves share a frame. A drawing updates its surface on each move.
///
/// The candidate's choice and the size on show are kept apart. A window that
/// shrinks clamps what is shown and leaves the choice alone, so widening it
/// again brings the pane back instead of leaving it at the smallest size the
/// window ever forced.
export function attachSplitter({
  handle,
  pane,
  axis,
  side = "before",
  target,
  property,
  storageKey,
  bounds,
  storage,
  resizeTargets = [],
  keyStep,
  resettable = true,
  deferDrag = true,
  onResize,
  applySize,
}) {
  const { client, extent } = AXES[axis];
  let chosen = storageKey ? storedSize(storageKey, storage) : null;
  let drag = null;
  let frame = 0;

  const measured = () => pane.getBoundingClientRect()[extent];

  /// Puts the chosen size, clamped, into the layout and describes the result.
  /// With no choice the property is removed and the stylesheet's own sizing
  /// applies. That size is reported as measured and never clamped: the bounds
  /// hold a choice, not the stylesheet, which can give the pane more than
  /// `max` where a larger root font outgrows the window. The range reported
  /// then stretches to take that size in, because a value outside its own
  /// range is one a screen reader has no position for; the bounds a choice is
  /// held to are not moved by it.
  function show(limits = bounds()) {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    const size = chosen === null ? null : clampSize(chosen, limits);
    let range;
    if (applySize) range = applySize(size, limits);
    else if (size === null) target.style.removeProperty(property);
    // A collapsed drawer can shrink its parent. Keep the size it will
    // reopen with until the divider has a box to measure against again.
    else if (handle.getClientRects().length)
      target.style.setProperty(property, `${size}px`);
    const now = Math.round(range?.now ?? measured());
    handle.setAttribute(
      "aria-valuemin",
      String(Math.min(Math.round(range?.min ?? limits.min), now)),
    );
    handle.setAttribute(
      "aria-valuemax",
      String(Math.max(Math.round(limits.max), now)),
    );
    handle.setAttribute("aria-valuenow", String(now));
  }

  function choose(size) {
    chosen = size;
    onResize?.();
  }

  function finish(limits) {
    // A key can make a choice while the pointer is still down. A later
    // move must not resize the pane from the drag's original position.
    if (drag) {
      const { id } = drag;
      drag = null;
      if (handle.hasPointerCapture?.(id)) handle.releasePointerCapture(id);
    }
    if (storageKey)
      writeStored(storageKey, chosen === null ? "" : String(chosen), storage);
    show(limits);
  }

  function reset() {
    chosen = null;
    finish();
  }

  function scheduleRefresh() {
    frame ||= requestAnimationFrame(refresh);
  }

  handle.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || drag) return;
    // Stops the press from starting a text selection. It also stops the
    // press from moving the focus, which is wanted: a candidate who drags
    // while typing goes on typing, and the keyboard reaches the handle by Tab.
    event.preventDefault();
    drag = {
      id: event.pointerId,
      origin: event[client],
      last: event[client],
      size: measured(),
      pending: null,
    };
    handle.setPointerCapture(event.pointerId);
  });
  function track(event) {
    if (drag?.id !== event.pointerId || drag.last === event[client])
      return false;
    drag.last = event[client];
    drag.pending = movedSize(drag.size, drag.last - drag.origin, side);
    return true;
  }
  handle.addEventListener("pointermove", (event) => {
    if (!track(event)) return;
    if (deferDrag) scheduleRefresh();
    else updateDrag(false);
  });
  function updateDrag(released) {
    // A release can beat the resize observer. Only a new move on a visible
    // divider may replace the last choice, using the room available now.
    // Expanding the drawing hides the divider but keeps its layout box.
    const visible =
      handle.getClientRects().length > 0 &&
      getComputedStyle(handle).visibility === "visible";
    const limits = bounds();
    if (visible && drag.pending !== null) {
      choose(clampSize(drag.pending, limits));
      drag.pending = null;
    }
    if (visible && !released) return show(limits);
    finish(limits);
  }
  for (const ending of ["pointerup", "pointercancel", "lostpointercapture"]) {
    handle.addEventListener(ending, (event) => {
      if (drag?.id !== event.pointerId) return;
      if (ending === "pointerup") track(event);
      updateDrag(true);
    });
  }
  handle.addEventListener("keydown", (event) => {
    // A chord is the page's or the browser's: Alt+Enter yields the turn and
    // Alt+ArrowLeft goes back, and neither is a request to move the divider.
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    if (resettable && event.key === "Enter") {
      event.preventDefault();
      reset();
      return;
    }
    const limits = bounds();
    const size = keyedSize(event.key, axis, side, measured(), limits, keyStep);
    if (size === null) return;
    event.preventDefault();
    choose(size);
    finish(limits);
  });
  if (resettable) handle.addEventListener("dblclick", reset);
  function refresh() {
    if (drag) updateDrag(false);
    else show();
  }
  window.addEventListener("resize", refresh);
  show();
  if (window.ResizeObserver && resizeTargets.length) {
    const observer = new ResizeObserver(scheduleRefresh);
    for (const element of resizeTargets) observer.observe(element);
  }
  return refresh;
}
