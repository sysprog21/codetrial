import assert from "node:assert/strict";
import { test } from "node:test";
import { assertSolves, rejectingLabels } from "./compiler-explorer-fixture.js";

const problem = "simplify-path";
const name = "last name without a trailing slash";
const parent = "parent as the last segment";
const dot = "dot as the last segment";

// Handles a segment on reaching the slash after it, then leaves the text after
// the last slash to `tail`.
const scan = (tail) => (path) => {
  const stack = [];
  let part = "";
  for (const ch of path) {
    if (ch !== "/") {
      part += ch;
      continue;
    }
    if (part === "..") stack.pop();
    else if (part && part !== ".") stack.push(part);
    part = "";
  }
  tail(stack, part);
  return "/" + stack.join("/");
};

test("simplify-path cases reject a mishandled last segment", () => {
  for (const [slip, tail, labels] of [
    ["dropped", () => {}, [name, parent]],
    [
      "unchecked push",
      (stack, part) => {
        if (part) stack.push(part);
      },
      [parent, dot],
    ],
    [
      "only .. checked",
      (stack, part) => {
        if (part === "..") stack.pop();
        else if (part) stack.push(part);
      },
      [dot],
    ],
    [
      "only . checked",
      (stack, part) => {
        if (part && part !== ".") stack.push(part);
      },
      [parent],
    ],
    [
      "names dropped",
      (stack, part) => {
        if (part === "..") stack.pop();
      },
      [name],
    ],
  ]) {
    assert.deepEqual(rejectingLabels(problem, scan(tail)), labels, slip);
  }
});

test("simplify-path cases accept a closing slash and a split walk", () => {
  const closed = scan(() => {});
  assertSolves(
    problem,
    (path) => closed(path + "/"),
    (label) => `the scan over path + "/" must pass "${label}"`,
  );

  const splitWalk = (path) => {
    const stack = [];
    for (const part of path.split("/")) {
      if (part === "..") stack.pop();
      else if (part && part !== ".") stack.push(part);
    }
    return "/" + stack.join("/");
  };
  assertSolves(
    problem,
    splitWalk,
    (label) => `the split walk must pass "${label}"`,
  );
});
