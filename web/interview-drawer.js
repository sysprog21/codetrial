import { clamp } from "./lib.js";
import { attachSplitter } from "./splitter.js";

export function mountInterviewDrawer(panel) {
  const drawer = panel.querySelector(".test-drawer");
  const handle = panel.querySelector(".drawer-resizer");
  const example = panel.querySelector("#example-board");
  const surface = panel.querySelector(".example-surface");
  const results = panel.querySelector("#results-body");
  const toolbar = panel.querySelector(".editor-toolbar");
  let lastDrawingHeight = null;

  // The drawer's own sections only: a result's toggle stays open inside
  // collapsed results.
  function expanded() {
    return (
      drawer.querySelector(":scope > details[open]") !== null || !results.hidden
    );
  }

  function limits() {
    return {
      min: 160,
      max: Math.max(
        160,
        Math.min(
          panel.clientHeight * 0.7,
          panel.clientHeight -
            (toolbar?.offsetHeight ?? 0) -
            handle.offsetHeight -
            128,
        ),
      ),
    };
  }

  function paint(height, { min, max }) {
    // Closing Example should not move the editor above Results. Only a
    // drag or a key keeps a reopened drawing from following the panel.
    const automatic = example.open
      ? panel.clientHeight * 0.45
      : lastDrawingHeight;
    if (!expanded() || (height === null && automatic === null)) {
      drawer.style.height = "auto";
      return { min: 0, now: drawer.clientHeight };
    }
    const size = height ?? clamp(automatic, min, max);
    if (example.open) lastDrawingHeight = size;
    drawer.style.height = `${size}px`;
    // An expanded board sizes itself over the panel; its docked height is
    // measured again when it shrinks, not from the box it floats in.
    if (example.open && !example.hasAttribute("data-expanded")) {
      // Reserve room for summaries, tools and results; the drawing scrolls
      // inside its viewport without changing the model's coordinates.
      const contentHeight = [...drawer.children].reduce((total, node) => {
        if (node.hidden) return total;
        const style = getComputedStyle(node);
        return (
          total +
          node.getBoundingClientRect().height +
          parseFloat(style.marginTop) +
          parseFloat(style.marginBottom)
        );
      }, 0);
      const other = contentHeight - surface.getBoundingClientRect().height;
      surface.style.height = `${Math.max(120, drawer.clientHeight - other)}px`;
    }
  }

  const refresh = attachSplitter({
    handle,
    pane: drawer,
    axis: "y",
    side: "after",
    bounds: limits,
    keyStep: 24,
    resettable: false,
    // A key pressed before the next frame steps from the resized drawing.
    deferDrag: false,
    onResize() {
      if (!expanded()) example.open = true;
    },
    applySize: paint,
    resizeTargets: toolbar ? [panel, toolbar] : [panel],
  });
  for (const details of drawer.querySelectorAll("details"))
    details.addEventListener("toggle", refresh);
  new MutationObserver(refresh).observe(results, {
    attributes: true,
    attributeFilter: ["hidden"],
    childList: true,
    subtree: true,
  });
  return refresh;
}
