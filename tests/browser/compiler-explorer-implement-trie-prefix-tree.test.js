import assert from "node:assert/strict";
import { test } from "node:test";
import { assertSolves, rejectingLabels } from "./compiler-explorer-fixture.js";

const PROBLEM = "implement-trie-prefix-tree";
const NO_WORD = "prefix no word begins with";
const WORD_END = "prefix reaches the end of the word";

const INSERT_AFTER_MISS = "insert after a failed lookup";
const SHORTER_FIRST = "shorter word stored first";
const LONGER_FIRST = "longer word stored first";
const SAME_WORD_TWICE = "same word registered twice";
const PREFIX_BEFORE_SEARCH = "prefix lookup before word search";

// Replay each case with one fault in insertion, prefix lookup or word membership.
const replay =
  (fault) =>
  ([, ...operations], [, ...args]) => {
    const newNode = () => ({ children: new Map(), isWord: false });
    const root = newNode();
    const words = [];
    const failedLookups = new Set();
    const index = {
      insert(word) {
        words.push(word);
        let node = root;
        for (let i = 0; i < word.length; i++) {
          const letter = word[i];
          if (fault === "clears a shorter word") node.isWord = false;
          // Replacing the final node loses its existing descendants.
          const replace =
            fault === "replaces the last node" && i === word.length - 1;
          if (replace || !node.children.has(letter))
            node.children.set(letter, newNode());
          node = node.children.get(letter);
        }
        node.isWord = fault === "toggles the word ending" ? !node.isWord : true;
        return null;
      },
      search(word) {
        let node = root;
        for (const letter of word) node = node?.children.get(letter);
        return node?.isWord ?? false;
      },
      startsWith(prefix) {
        if (fault === "only checks the first word")
          return words[0]?.startsWith(prefix) ?? false;
        if (fault === "only checks the last word")
          return words.at(-1)?.startsWith(prefix) ?? false;
        if (fault === "accepts any one-letter prefix" && prefix.length === 1)
          return true;
        if (fault === "checks only the first letter of shorter prefixes")
          return words.some((word) =>
            prefix.length < word.length
              ? word[0] === prefix[0]
              : word.startsWith(prefix),
          );
        if (fault === "caches a failed lookup" && failedLookups.has(prefix))
          return false;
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
          if (!next && fault === "caches a failed lookup")
            failedLookups.add(prefix);
          if (!next)
            return fault === "stops where a stored word ends" && node.isWord;
          node = next;
        }
        if (fault === "marks a prefix as a word") node.isWord = true;
        return (
          fault !== "refuses a prefix with nothing stored past it" ||
          node.children.size > 0
        );
      },
    };
    return [null, ...operations.map((name, at) => index[name](...args[at]))];
  };

for (const [fault, labels] of [
  ["always answers true", [NO_WORD, WORD_END, INSERT_AFTER_MISS]],
  ["caches a failed lookup", [INSERT_AFTER_MISS]],
  ["only checks the first word", [INSERT_AFTER_MISS]],
  ["only checks the last word", [INSERT_AFTER_MISS]],
  ["clears a shorter word", [SHORTER_FIRST]],
  ["replaces the last node", [LONGER_FIRST]],
  ["toggles the word ending", [SAME_WORD_TWICE]],
  ["marks a prefix as a word", [PREFIX_BEFORE_SEARCH]],
  ["checks only the first letter of shorter prefixes", [NO_WORD]],
  ["accepts any one-letter prefix", [NO_WORD]],
  ["compares only the first letter", [NO_WORD, WORD_END]],
  ["stops where a stored word ends", [WORD_END]],
  ["refuses a one-letter prefix", [WORD_END]],
  ["ignores the first letter", [NO_WORD]],
  ["stores the letter it misses", [NO_WORD]],
  ["matches anywhere in a word", [NO_WORD]],
  ["checks only the length and both end letters", [NO_WORD]],
  ["refuses a prefix with nothing stored past it", [WORD_END]],
]) {
  test(`${PROBLEM} rejects a trie that ${fault}`, () => {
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
