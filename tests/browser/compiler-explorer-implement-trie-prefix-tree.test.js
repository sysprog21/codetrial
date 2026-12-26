import assert from "node:assert/strict";
import { test } from "node:test";
import { assertSolves, rejectingLabels } from "./compiler-explorer-fixture.js";

const PROBLEM = "implement-trie-prefix-tree";
const NO_WORD = "prefix no word begins with";
const WORD_END = "prefix reaches the end of the word";

// Replays a case on a trie. Each `fault` is one wrong startsWith; insert and
// search stay correct under all of them.
const replay =
  (fault) =>
  ([, ...operations], [, ...args]) => {
    const newNode = () => ({ children: new Map(), isWord: false });
    const root = newNode();
    const words = [];
    const index = {
      insert(word) {
        words.push(word);
        let node = root;
        for (const letter of word) {
          if (!node.children.has(letter)) node.children.set(letter, newNode());
          node = node.children.get(letter);
        }
        node.isWord = true;
        return null;
      },
      search(word) {
        let node = root;
        for (const letter of word) node = node?.children.get(letter);
        return node?.isWord ?? false;
      },
      startsWith(prefix) {
        if (fault === "always answers true") return true;
        if (fault === "refuses a one-letter prefix" && prefix.length === 1)
          return false;
        if (fault === "ignores the first letter")
          return words.some((word) =>
            word.slice(1).startsWith(prefix.slice(1)),
          );
        if (fault === "matches anywhere in a word")
          return words.some((word) => word.includes(prefix));
        if (fault === "checks only the length and both end letters")
          return words.some(
            (word) =>
              word[0] === prefix[0] &&
              word[prefix.length - 1] === prefix.at(-1),
          );
        const letters =
          fault === "compares only the first letter" ? prefix[0] : prefix;
        let node = root;
        for (const letter of letters) {
          const next = node.children.get(letter);
          if (!next && fault === "stores the letter it misses")
            node.children.set(letter, newNode());
          if (!next)
            return fault === "stops where a stored word ends" && node.isWord;
          node = next;
        }
        return (
          fault !== "refuses a prefix with nothing stored past it" ||
          node.children.size > 0
        );
      },
    };
    return [null, ...operations.map((name, at) => index[name](...args[at]))];
  };

for (const [fault, labels] of [
  ["always answers true", [NO_WORD, WORD_END]],
  ["compares only the first letter", [NO_WORD, WORD_END]],
  ["stops where a stored word ends", [WORD_END]],
  ["refuses a one-letter prefix", [WORD_END]],
  ["ignores the first letter", [NO_WORD]],
  ["stores the letter it misses", [NO_WORD]],
  ["matches anywhere in a word", [NO_WORD]],
  ["checks only the length and both end letters", [NO_WORD]],
  ["refuses a prefix with nothing stored past it", [WORD_END]],
]) {
  test(`${PROBLEM} rejects a startsWith that ${fault}`, () => {
    assert.deepEqual(rejectingLabels(PROBLEM, replay(fault)), labels);
  });
}

test(`${PROBLEM} accepts a correct trie`, () => {
  assertSolves(
    PROBLEM,
    replay("none"),
    (label) => `a correct trie must pass "${label}"`,
  );
});
