import { DIAGNOSTIC } from "./lib.js";

// The bank permits grids up to 64 by 64. A full quad tree has
// (4 * n * n - 1) / 3 nodes; count expanded visits, not unique objects,
// because a small shared graph can otherwise produce exponential output.
export const MAX_QUAD_TREE_NODES = (4 * 64 ** 2 - 1) / 3;

const ANSI_PATTERN = /\x1b\[[0-?]*[ -/]*[@-~]/g;

// A compiled harness writes this to stdout before the first case and after
// every case, so the text ahead of the results JSON splits into what each case
// printed; what a constructor printed before main is left ahead of the first.
// Unit separators, which an answer has no reason to print.
const CASE_END = "\x1fCT\x1f";
// The same bytes as a C, C++ and Java literal: an octal escape stops at three
// digits, where a hex one would run on into the C after it.
const CASE_END_LITERAL = '"\\037CT\\037"';
// Java encodes System.out in the runner's locale, and an ASCII one turns every
// non-ASCII character an answer prints or returns into "?". The stream is
// buffered as the JVM's own is, with autoflush so that every print is written
// through. java.lang is spelled out so that an answer's own System needs no setOut.
// The encoding goes by name, since the Charset overload needs JDK 10 and the
// harness compiles on 8; the exception is caught here so main declares none.
const JAVA_UTF8_STDOUT =
  'try { java.lang.System.setOut(new java.io.PrintStream(new java.io.BufferedOutputStream(new java.io.FileOutputStream(java.io.FileDescriptor.out)), true, "UTF-8")); } catch (java.io.UnsupportedEncodingException e) { throw new java.lang.AssertionError(e); }';

/// The case statements with `marker` ahead of the first and after each one,
/// the layout parseCompilerResults splits on.
const markedCases = (statements, marker) =>
  [marker, ...statements.flatMap((statement) => [statement, marker])].join(
    "\n",
  );

const CPP_TYPES = {
  boolean: "bool",
  character: "char",
  double: "double",
  integer: "int",
  string: "string",
  void: "void",
  ListNode: "ListNode*",
  Node: "Node*",
  TreeNode: "TreeNode*",
};

const C_TYPES = {
  boolean: "bool",
  character: "char",
  double: "double",
  integer: "int",
  string: "char*",
  void: "void",
  ListNode: "struct ListNode*",
  Node: "struct Node*",
  TreeNode: "struct TreeNode*",
};

const JAVA_TYPES = {
  boolean: "boolean",
  character: "char",
  double: "double",
  integer: "int",
  string: "String",
  void: "void",
  ListNode: "ListNode",
  Node: "Node",
  TreeNode: "TreeNode",
};

export function stripAnsi(text) {
  return String(text || "").replace(ANSI_PATTERN, "");
}

export function compilerType(type, language) {
  if (type.endsWith("[]")) {
    const item = compilerType(type.slice(0, -2), language);
    if (language === "c") return `${item}*`;
    return language === "cpp" ? `vector<${item}>` : `${item}[]`;
  }
  const list = type.match(/^list<(.+)>$/);
  if (list) {
    const item = compilerType(list[1], language);
    if (language === "c") return `${item}*`;
    return language === "cpp"
      ? `vector<${item}>`
      : `List<${boxedJavaType(item)}>`;
  }
  const mapped = ({ c: C_TYPES, cpp: CPP_TYPES, java: JAVA_TYPES }[language] ||
    {})[type];
  if (!mapped) throw new Error(`Unsupported ${language} type: ${type}`);
  return mapped;
}

export function nativeLiteral(value, type, language) {
  if (type.endsWith("[]"))
    return arrayLiteral(value, type.slice(0, -2), language);
  const list = type.match(/^list<(.+)>$/);
  if (list) return listLiteral(value, list[1], language);
  if (type === "string")
    return language === "c" ? cStringLiteral(value) : JSON.stringify(value);
  if (type === "character") return charLiteral(value);
  if (type === "boolean") return value ? "true" : "false";
  if (type === "integer") return String(value);
  // javac types a numeral without point or exponent as int even for a double.
  // From 1e21 String() writes an exponent, which a trailing ".0" would break.
  if (type === "double") {
    const text = String(value);
    return /[.e]/.test(text) ? text : `${text}.0`;
  }
  if (type === "ListNode")
    return helperCall("listNode", value, "integer[]", language);
  if (type === "Node")
    throw new Error("Node literals require argTypes preparation");
  if (type === "ListNode[]") return arrayLiteral(value, "ListNode", language);
  if (type === "TreeNode") return treeNodeLiteral(value, language);
  throw new Error(`Unsupported literal type: ${type}`);
}

/// Every language the editor offers, in tab order. The list lives here because
/// the only thing that ever removes one from it is what the harness below can
/// generate. Frozen because it is exported: a caller that filtered it in place
/// would change what every later caller is offered.
export const ALL_LANGUAGES = Object.freeze([
  "python",
  "javascript",
  "c",
  "cpp",
  "java",
]);

/// The languages that compile through Compiler Explorer rather than running in
/// a Worker.
export const COMPILED_LANGUAGES = Object.freeze(["c", "cpp", "java"]);

// C, C++ and Java runs leave the machine, which the editor toolbar says out loud.
// Setting this to an empty string turns those runs off instead of pointing them
// somewhere else; the editor withdraws those language choices too.
//
// /runtime-config.js always sets this, and the server builds its CSP from the
// same value, so the literal below is only reached by tests that import this
// module directly. Read on each call rather than at import, so the setting
// cannot be frozen by whichever page happened to load this module first.
export const compilerExplorerBaseUrl = () =>
  globalThis.CODETRIAL_COMPILER_EXPLORER_BASE_URL ?? "https://godbolt.org";
/// The one reading of "compiled runs are on", for the tabs, the runner and
/// the toolbar disclosure alike. The server writes both globals together, so
/// they agree, but a reader that checked only one of them could not tell.
export const compiledTestsEnabled = () =>
  globalThis.CODETRIAL_COMPILER_EXPLORER_ENABLED !== false &&
  Boolean(compilerExplorerBaseUrl());

/// Why this judge cannot be run, in a sentence the candidate can read, and
/// the short reason shown in the language menu. Keeping both beside the rule
/// that withholds a language prevents its explanation and label from drifting.
///
/// C has no classes, so generateHarness refuses a class judge for it and a
/// candidate would otherwise find that out by writing a whole solution and
/// pressing run.
export function harnessAvailability(language, spec, execution = true) {
  if (
    execution &&
    !compiledTestsEnabled() &&
    COMPILED_LANGUAGES.includes(language)
  ) {
    return {
      message:
        "Compiled language tests are disabled by this server. Choose Python or JavaScript to run tests.",
      reason: "disabled by server",
    };
  }
  if (language === "c" && !spec) {
    return {
      message:
        "C is available only after function-style tests load. Choose another language or reload to retry.",
      reason: "waiting for judge",
    };
  }
  if (language === "c" && spec.kind === "class") {
    return {
      message:
        "This problem asks for a class, and the C harness only builds function judges.",
      reason: "class problem",
    };
  }
  return null;
}

/// The runner needs the candidate-facing explanation without the menu label.
export function harnessGap(language, spec, execution = true) {
  return harnessAvailability(language, spec, execution)?.message ?? null;
}

/// Withhold C until the judge proves it is function-style, so a slow fetch
/// cannot let a candidate start a class problem in an untestable language.
export function languagesFor(spec, execution = true) {
  return ALL_LANGUAGES.filter(
    (language) => !harnessAvailability(language, spec, execution),
  );
}

export function generateHarness(language, spec, candidateCode) {
  if (!COMPILED_LANGUAGES.includes(language))
    throw new Error(`Unsupported harness language: ${language}`);
  if (spec.kind === "class" && language === "c")
    throw new Error("Only function judges are supported for C");
  if (spec.kind === "class")
    return language === "cpp"
      ? cppClassHarness(spec, candidateCode)
      : javaClassHarness(spec, candidateCode);
  if (spec.kind !== "function")
    throw new Error("Only function judges are supported");
  if (language === "c") return cHarness(spec, candidateCode);
  return language === "cpp"
    ? cppHarness(spec, candidateCode)
    : javaHarness(spec, candidateCode);
}

const CANDIDATE_MARKER = "CODETRIAL_CANDIDATE_CODE";

/// How many harness lines come before the candidate's first line. Measured on
/// a harness built around a marker rather than counted by hand, so a line added
/// to a prelude moves the remap with it.
export function harnessLineOffset(language, spec) {
  const source = generateHarness(language, spec, CANDIDATE_MARKER);
  return (
    source.slice(0, source.indexOf(CANDIDATE_MARKER)).split("\n").length - 1
  );
}

export function parseCompilerResults(stdout) {
  const text = compilerText(stdout);
  for (
    let index = text.lastIndexOf("{");
    index >= 0;
    index = text.lastIndexOf("{", index - 1)
  ) {
    try {
      const parsed = JSON.parse(text.slice(index).trim());
      if (Array.isArray(parsed.results)) {
        // The first piece was printed before any case ran: no case's.
        const printed = text.slice(0, index).split(CASE_END).slice(1);
        parsed.results.forEach((result, caseIndex) => {
          if (printed[caseIndex] && result && typeof result === "object")
            result.output = printed[caseIndex];
        });
        return parsed;
      }
    } catch {
      // Keep scanning earlier braces; candidate debug output may contain JSON.
    }
    if (index === 0) break;
  }
  return { setupError: "The run produced no JSON results." };
}

/// `editor` is `{ offset, lineCount }` for remapping compile errors to the
/// candidate's lines; without it the compiler's text passes through as is.
export function mapCompilerResponse(response, editor = null) {
  if (!response)
    return { setupError: "Compiler Explorer did not return a response." };
  if (response.timedOut)
    return {
      setupError: "Compiler Explorer timed out before the run completed.",
      diagnostic: DIAGNOSTIC.timeout,
    };
  if (response.didExecute === false) {
    const text = compilerText(response.buildResult?.stderr || response.stderr);
    const diagnostics = editor ? remapDiagnostics(text, editor) : text;
    return {
      setupError:
        diagnostics || "Compilation failed before the tests could run.",
      diagnostic: DIAGNOSTIC.other,
    };
  }
  if (response.code && response.code !== 0) {
    const diagnostics = compilerText(response.stderr);
    return {
      setupError:
        diagnostics || `Compiler Explorer exited with status ${response.code}.`,
      diagnostic: DIAGNOSTIC.runtimeSignal,
    };
  }
  return parseCompilerResults(response.stdout);
}

// clang, g++ and javac on Compiler Explorer all name the file `<source>`;
// javac leaves the column out. g++ 16 indents the location of each candidate
// it lists under a failed call, with its own excerpt below it. Any other file
// is a library header, reached through a template or a macro, whose lines are
// already its own.
const LOCATION = /^(\s*)([^\s:|]+):(\d+):(?:\d+:)?/;
// The include chain printed above an error in a header names the harness line
// that pulled the header in.
const INCLUDED_FROM = /^(In file included from |\s+from )<source>:(\d+)/;
// The `  56 |     }` excerpt clang and g++ print under a location, and the
// `     |     ^` caret line, which has no number.
const EXCERPT_GUTTER = /^(\s*)(\d*)\s*\|/;
// javac's excerpt is the bare source line followed by a line holding a caret.
const JAVAC_CARET = /^\s*\^\s*$/;
// g++ names the function or scope the next location sits in, with no line.
const SCOPE = /^<source>: (?:In |At )/;
// An unclosed `{` in the candidate's code swallows the rest of the harness, and
// each compiler reports it at the harness's last line: g++, javac and clang in
// that order. The errors around it come from the same brace, not a signature.
const END_OF_INPUT =
  /at end of input$|reached end of file while parsing$|error: expected '}'$/;
// The harness compiles on its own, so a name it defines twice is one the
// candidate also defined, such as their own `main` or `class Main`.
const CLASH = / error: (?:redefinition of |duplicate class: )/;

export const HARNESS_SIGNATURE_NOTE =
  "The tests call the original function signature; check that it is unchanged.";

/// Find editor positions in diagnostics after remapDiagnostics has translated
/// them. This deliberately does not subtract the harness offset again.
export function compilerDiagnosticLocations(text, lineCount) {
  if (!Number.isSafeInteger(lineCount) || lineCount < 1) return [];
  const lines = String(text).split("\n");
  const locations = [];
  let afterLocation = false;
  for (let outputLine = 0; outputLine < lines.length; outputLine++) {
    // javac echoes the source line between its location and caret. Candidate
    // text can look exactly like a diagnostic, so that excerpt must stay plain.
    const excerpt =
      afterLocation && JAVAC_CARET.test(lines[outputLine + 1] ?? "");
    afterLocation = false;
    if (excerpt) continue;
    const included = lines[outputLine].match(INCLUDED_FROM);
    const location = included ? null : lines[outputLine].match(LOCATION);
    afterLocation = location !== null;
    if (!included && (!location || location[2] !== "<source>")) continue;
    const editorLine = Number(included ? included[2] : location[3]);
    if (editorLine < 1 || editorLine > lineCount) continue;
    locations.push({ outputLine, editorLine });
  }
  return locations;
}

/// A position outside the candidate's code has no editor line to give, so it
/// is named as the harness and its excerpt, code they never wrote, is
/// dropped. A renamed or retyped function is the usual way there, and the note
/// says so once, for the candidate and for Jim, who reads it via setupError.
function remapDiagnostics(text, { offset, lineCount }) {
  const lines = [];
  const outside = (editorLine) => editorLine < 1 || editorLine > lineCount;
  let inHarness = false;
  let inHeader = false;
  // An excerpt can run past the code its location names: clang's "declared
  // here" under a renamed C function prints every line from that function down
  // to the harness call. Each numbered line is judged on its own, and the
  // unnumbered marker lines under it go with it.
  let hidingExcerpt = false;
  let harnessError = false;
  let unclosed = false;
  let scope = null;
  let afterLocation = false;
  const inputLines = text.split("\n");
  for (let index = 0; index < inputLines.length; index++) {
    const line = inputLines[index];
    // javac prints the source excerpt without a gutter, directly between its
    // location and caret. Only that position tells candidate text such as
    // `<source>:1:2:` from another location, and a bare `^` in the code from
    // the caret. Decide before any location parser can change the harness
    // state.
    const excerpt =
      afterLocation && JAVAC_CARET.test(inputLines[index + 1] ?? "");
    afterLocation = false;
    if (excerpt) {
      if (!inHarness) lines.push(line);
      continue;
    }
    if (SCOPE.test(line)) {
      lines.push(line);
      scope = lines.length - 1;
      continue;
    }
    const included = line.match(INCLUDED_FROM);
    if (included) {
      const [prefix, lead, number] = included;
      const editorLine = Number(number) - offset;
      const rest = line.slice(prefix.length);
      if (outside(editorLine)) lines.push(`${lead}<test harness>${rest}`);
      else lines.push(`${lead}<source>:${editorLine}${rest}`);
      continue;
    }
    const location = line.match(LOCATION);
    if (location) {
      afterLocation = true;
      const [prefix, indent, file, number] = location;
      const editorLine = Number(number) - offset;
      inHeader = file !== "<source>";
      inHarness = !inHeader && outside(editorLine);
      hidingExcerpt = inHarness;
      const endOfInput = inHarness && END_OF_INPUT.test(line);
      unclosed ||= endOfInput;
      // Only an error earns the note. A harness `note:` is the prelude's side
      // of an error in the candidate's code, such as the first definition of
      // a ListNode they redefined, which no signature check would fix.
      harnessError ||=
        inHarness && line.includes(" error: ") && !CLASH.test(line);
      if (scope !== null && inHarness && !endOfInput)
        lines[scope] =
          `<test harness>:${lines[scope].slice("<source>:".length)}`;
      scope = null;
      if (inHeader) lines.push(line);
      else if (endOfInput)
        lines.push(
          `${indent}<source>:${lineCount}:${line.slice(prefix.length)}`,
        );
      else if (inHarness)
        lines.push(`${indent}<test harness>:${line.slice(prefix.length)}`);
      else
        lines.push(
          `${indent}<source>:${editorLine}${line.slice(`${indent}<source>:${number}`.length)}`,
        );
      continue;
    }
    const gutter = line.match(EXCERPT_GUTTER);
    if (gutter && inHeader) {
      lines.push(line);
      continue;
    }
    if (gutter) {
      const width = gutter[1].length + gutter[2].length;
      const editorLine = Number(gutter[2]) - offset;
      if (gutter[2]) hidingExcerpt = inHarness || outside(editorLine);
      if (hidingExcerpt) continue;
      lines.push(
        gutter[2]
          ? String(editorLine).padStart(width) + line.slice(width)
          : line,
      );
      continue;
    }
    if (JAVAC_CARET.test(line)) {
      if (inHarness) continue;
    }
    lines.push(line);
  }
  if (harnessError && !unclosed) lines.push(HARNESS_SIGNATURE_NOTE);
  return lines.join("\n");
}

function cHarness(spec, candidateCode) {
  return `#include <limits.h>
#include <math.h>
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
/* POSIX, hidden by -std=c17. Declared alone: _POSIX_C_SOURCE would also
   declare strdup and getline, which an answer may define itself. */
FILE* open_memstream(char** buffer, size_t* size);
FILE* fdopen(int fd, const char* mode);
struct ListNode { int val; struct ListNode* next; };
struct TreeNode { int val; struct TreeNode* left; struct TreeNode* right; };
struct Node { int val; struct Node* next; struct Node* random; struct Node** neighbors; int numNeighbors; struct Node* left; struct Node* right; bool isLeaf; struct Node* topLeft; struct Node* topRight; struct Node* bottomLeft; struct Node* bottomRight; };
static struct Node** originalRandomNodes = NULL;
static int originalRandomNodesSize = 0;
static struct Node** originalGraphNodes = NULL;
static int originalGraphNodesSize = 0;
static void json_string(FILE* out, const char* value) { fputc('"', out); for (const unsigned char* p = (const unsigned char*)(value ? value : ""); *p; ++p) { if (*p == '\\\\' || *p == '"') { fputc('\\\\', out); fputc(*p, out); } else if (*p < 0x20) fprintf(out, "\\\\u%04x", *p); else fputc(*p, out); } fputc('"', out); }
static struct ListNode* listNode(int* values, int size) { struct ListNode dummy = {0, NULL}; struct ListNode* tail = &dummy; for (int i = 0; i < size; i++) { tail->next = malloc(sizeof(*tail->next)); tail = tail->next; tail->val = values[i]; tail->next = NULL; } return dummy.next; }
static struct ListNode* listNodeCycle(int* values, int size, int pos) { struct ListNode* head = listNode(values, size); struct ListNode* tail = NULL; struct ListNode* cycle = NULL; int index = 0; for (struct ListNode* node = head; node; node = node->next, index++) { tail = node; if (index == pos) cycle = node; } if (tail && cycle) tail->next = cycle; return head; }
static struct TreeNode** grow_tree_queue(struct TreeNode** queue, int capacity) { struct TreeNode** grown = realloc(queue, (size_t)capacity * sizeof(*queue)); if (!grown) exit(EXIT_FAILURE); return grown; }
static struct TreeNode* treeNode(int* values, bool* nulls, int size) { if (!size || nulls[0]) return NULL; struct TreeNode** nodes = calloc(size, sizeof(*nodes)); for (int i = 0; i < size; i++) if (!nulls[i]) { nodes[i] = calloc(1, sizeof(*nodes[i])); nodes[i]->val = values[i]; } for (int i = 0, child = 1; i < size && child < size; i++) { if (!nodes[i]) continue; if (child < size) nodes[i]->left = nodes[child++]; if (child < size) nodes[i]->right = nodes[child++]; } struct TreeNode* root = nodes[0]; free(nodes); return root; }
static struct TreeNode* findTreeNode(struct TreeNode* root, int value) { int capacity = 64, head = 0, tail = 0; struct TreeNode* found = NULL; struct TreeNode** queue = malloc((size_t)capacity * sizeof(*queue)); if (!queue) exit(EXIT_FAILURE); if (root) queue[tail++] = root; while (head < tail) { struct TreeNode* node = queue[head++]; if (node->val == value) { found = node; break; } if (tail + 2 > capacity) { capacity *= 2; queue = grow_tree_queue(queue, capacity); } if (node->left) queue[tail++] = node->left; if (node->right) queue[tail++] = node->right; } free(queue); return found; }
static bool isOriginalRandomNode(struct Node* node) { for (int i = 0; i < originalRandomNodesSize; i++) if (originalRandomNodes[i] == node) return true; return false; }
static bool isOriginalGraphNode(struct Node* node) { for (int i = 0; i < originalGraphNodesSize; i++) if (originalGraphNodes[i] == node) return true; return false; }
static struct Node* randomList(int values[][2], int size) { free(originalRandomNodes); originalRandomNodes = NULL; originalRandomNodesSize = 0; if (!size) return NULL; struct Node** nodes = calloc(size, sizeof(*nodes)); if (!nodes) exit(EXIT_FAILURE); for (int i = 0; i < size; i++) { nodes[i] = calloc(1, sizeof(*nodes[i])); nodes[i]->val = values[i][0]; } for (int i = 0; i < size; i++) { nodes[i]->next = i + 1 < size ? nodes[i + 1] : NULL; if (values[i][1] >= 0 && values[i][1] < size) nodes[i]->random = nodes[values[i][1]]; } originalRandomNodes = nodes; originalRandomNodesSize = size; return nodes[0]; }
static struct Node* graphNode(int** adjacency, int size, int* colSize) { free(originalGraphNodes); originalGraphNodes = NULL; originalGraphNodesSize = 0; if (!size) return NULL; struct Node** nodes = calloc(size, sizeof(*nodes)); if (!nodes) exit(EXIT_FAILURE); for (int i = 0; i < size; i++) { nodes[i] = calloc(1, sizeof(*nodes[i])); nodes[i]->val = i + 1; nodes[i]->numNeighbors = colSize[i]; nodes[i]->neighbors = calloc(colSize[i], sizeof(*nodes[i]->neighbors)); } for (int i = 0; i < size; i++) for (int j = 0; j < colSize[i]; j++) nodes[i]->neighbors[j] = nodes[adjacency[i][j] - 1]; originalGraphNodes = nodes; originalGraphNodesSize = size; return nodes[0]; }
static struct Node* nextTree(int* values, bool* nulls, int size) { if (!size || nulls[0]) return NULL; struct Node** nodes = calloc(size, sizeof(*nodes)); for (int i = 0; i < size; i++) if (!nulls[i]) { nodes[i] = calloc(1, sizeof(*nodes[i])); nodes[i]->val = values[i]; } for (int i = 0, child = 1; i < size && child < size; i++) { if (!nodes[i]) continue; if (child < size) nodes[i]->left = nodes[child++]; if (child < size) nodes[i]->right = nodes[child++]; } struct Node* root = nodes[0]; free(nodes); return root; }
static void json_int_array(FILE* out, const int* values, int size) { fputc('[', out); for (int i = 0; i < size; i++) { if (i) fputc(',', out); fprintf(out, "%d", values[i]); } fputc(']', out); }
static void json_double(FILE* out, double value) { if (isfinite(value)) fprintf(out, "%.17g", value); else fputs("null", out); }
static void json_double_array(FILE* out, const double* values, int size) { fputc('[', out); for (int i = 0; i < size; i++) { if (i) fputc(',', out); json_double(out, values[i]); } fputc(']', out); }
static void json_string_array(FILE* out, char** values, int size) { fputc('[', out); for (int i = 0; i < size; i++) { if (i) fputc(',', out); json_string(out, values[i]); } fputc(']', out); }
static void json_int_matrix(FILE* out, int** values, int size, int* colSize) { fputc('[', out); for (int i = 0; i < size; i++) { if (i) fputc(',', out); json_int_array(out, values[i], colSize[i]); } fputc(']', out); }
static void json_char_matrix(FILE* out, char** values, int size, int* colSize) { fputc('[', out); for (int i = 0; i < size; i++) { if (i) fputc(',', out); fputc('[', out); for (int j = 0; j < colSize[i]; j++) { if (j) fputc(',', out); char item[2] = { values[i][j], 0 }; json_string(out, item); } fputc(']', out); } fputc(']', out); }
static void json_string_matrix(FILE* out, char*** values, int size, int* colSize) { fputc('[', out); for (int i = 0; i < size; i++) { if (i) fputc(',', out); json_string_array(out, values[i], colSize[i]); } fputc(']', out); }
static void json_list(FILE* out, struct ListNode* node) { for (struct ListNode *slow = node, *fast = node; fast && fast->next; ) { slow = slow->next; fast = fast->next->next; if (slow == fast) { fputs("null,\\"error\\":", out); json_string(out, "Returned list must not reach a node twice."); return; } } fputc('[', out); for (int i = 0; node; node = node->next, i++) { if (i) fputc(',', out); fprintf(out, "%d", node->val); } fputc(']', out); }
static size_t tree_slot(struct TreeNode** seen, int bits, struct TreeNode* node) { size_t slot = (unsigned long long)node * 0x61C8864680B583EBull >> (64 - bits); while (seen[slot] && seen[slot] != node) slot = (slot + 1) & (((size_t)1 << bits) - 1); return slot; }
static void json_tree(FILE* out, struct TreeNode* root) { if (!root) { fputs("[]", out); return; } int bits = 6, capacity = 1 << bits, head = 0, tail = 0, nodes = 0; struct TreeNode** queue = malloc((size_t)capacity * sizeof(*queue)); struct TreeNode** seen = calloc((size_t)capacity, sizeof(*seen)); if (!queue || !seen) exit(EXIT_FAILURE); const char* error = NULL; queue[tail++] = root; while (head < tail && !error) { struct TreeNode* node = queue[head++]; if (!node) continue; size_t slot = tree_slot(seen, bits, node); if (seen[slot]) error = "Returned tree must not reach a node twice."; else if (++nodes > 100000) error = "Returned tree must not have more than 100000 nodes."; else { seen[slot] = node; if (tail + 2 > capacity) { capacity = 1 << ++bits; queue = grow_tree_queue(queue, capacity); free(seen); seen = calloc((size_t)capacity, sizeof(*seen)); if (!seen) exit(EXIT_FAILURE); for (int i = 0; i < head; i++) if (queue[i]) seen[tree_slot(seen, bits, queue[i])] = queue[i]; } queue[tail++] = node->left; queue[tail++] = node->right; } } free(seen); if (error) { free(queue); fputs("null,\\"error\\":", out); json_string(out, error); return; } while (tail > 0 && !queue[tail - 1]) tail--; fputc('[', out); for (int i = 0; i < tail; i++) { if (i) fputc(',', out); if (queue[i]) fprintf(out, "%d", queue[i]->val); else fputs("null", out); } fputc(']', out); free(queue); }
static void json_random_list(FILE* out, struct Node* node) { int limit = originalRandomNodesSize, count = 0; struct Node** nodes = malloc((size_t)(limit + 1) * sizeof(*nodes)); int* randoms = malloc((size_t)(limit + 1) * sizeof(*randoms)); if (!nodes || !randoms) exit(EXIT_FAILURE); const char* error = NULL; for (struct Node* cur = node; cur && count <= limit; cur = cur->next) { if (isOriginalRandomNode(cur)) { error = "Returned list must be a deep copy."; break; } nodes[count++] = cur; } if (!error && count > limit) { error = "Returned list must not have more nodes than the input."; for (struct Node *slow = node, *fast = node; fast && fast->next; ) { slow = slow->next; fast = fast->next->next; if (slow == fast) { error = "Returned list must not reach a node twice."; break; } } } for (int i = 0; !error && i < count; i++) { randoms[i] = -1; for (int j = 0; j < count; j++) if (nodes[i]->random == nodes[j]) { randoms[i] = j; break; } if (nodes[i]->random && randoms[i] < 0) error = "Returned random pointer must stay inside the copied list."; } if (error) { fputs("null,\\"error\\":", out); json_string(out, error); free(nodes); free(randoms); return; } fputc('[', out); for (int i = 0; i < count; i++) { if (i) fputc(',', out); fprintf(out, "[%d,", nodes[i]->val); if (randoms[i] < 0) fputs("null", out); else fprintf(out, "%d", randoms[i]); fputc(']', out); } fputc(']', out); free(nodes); free(randoms); }
static int compare_graph_neighbor_ids(const void* a, const void* b) { int left = *(const int*)a; int right = *(const int*)b; return (left > right) - (left < right); }
static void json_graph(FILE* out, struct Node* node) { if (!node) { fputs("[]", out); return; } struct Node* nodes[1024]; struct Node* seen[1024] = {0}; int count = 0; nodes[count++] = node; for (int i = 0; i < count && count < 1024; i++) { struct Node* cur = nodes[i]; if (isOriginalGraphNode(cur)) { fputs("null,\\"error\\":", out); json_string(out, "Returned graph must be a deep copy."); return; } if (cur->val <= 0 || cur->val >= 1024) { fputs("null,\\"error\\":", out); json_string(out, "Returned graph node IDs must be between 1 and 1023."); return; } seen[cur->val] = cur; for (int j = 0; cur->neighbors && j < cur->numNeighbors; j++) { struct Node* next = cur->neighbors[j]; if (!next) { fputs("null,\\"error\\":", out); json_string(out, "Returned graph has a NULL neighbor."); return; } if (next->val <= 0 || next->val >= 1024) { fputs("null,\\"error\\":", out); json_string(out, "Returned graph node IDs must be between 1 and 1023."); return; } if (isOriginalGraphNode(next)) { fputs("null,\\"error\\":", out); json_string(out, "Returned graph must be a deep copy."); return; } if (seen[next->val] && seen[next->val] != next) { fputs("null,\\"error\\":", out); json_string(out, "Returned graph must not contain distinct nodes with the same ID."); return; } if (!seen[next->val]) { seen[next->val] = next; nodes[count++] = next; } } } if (node->val != 1) { fputs("null,\\"error\\":", out); json_string(out, "Returned graph must start at node 1."); return; } fputc('[', out); for (int value = 1, printed = 0; value < 1024; value++) { struct Node* cur = NULL; for (int i = 0; i < count; i++) if (nodes[i]->val == value) cur = nodes[i]; if (!cur) continue; if (printed++) fputc(',', out); int degree = cur->neighbors ? cur->numNeighbors : 0; int* neighborIds = NULL; if (degree > 0) { neighborIds = malloc((size_t)degree * sizeof(*neighborIds)); if (!neighborIds) exit(EXIT_FAILURE); for (int j = 0; j < degree; j++) neighborIds[j] = cur->neighbors[j]->val; qsort(neighborIds, (size_t)degree, sizeof(*neighborIds), compare_graph_neighbor_ids); } json_int_array(out, neighborIds, degree); free(neighborIds); } fputc(']', out); }
static void json_next_tree(FILE* out, struct Node* root) { if (!root) { fputs("[]", out); return; } int capacity = 64, head = 0, tail = 0, levels = 0; struct Node** queue = malloc(capacity * sizeof(*queue)); int* levelEnd = malloc(capacity * sizeof(*levelEnd)); if (!queue || !levelEnd) { free(queue); free(levelEnd); fputs("null,\\"error\\":", out); json_string(out, "Out of memory while checking next pointers."); return; } queue[tail++] = root; while (head < tail) { int end = tail; for (int i = head; i < end; i++) { if (queue[i]->next != (i + 1 < end ? queue[i + 1] : NULL)) { fputs("null,\\"error\\":", out); json_string(out, "next pointers do not match the tree level order."); free(queue); free(levelEnd); return; } for (int side = 0; side < 2; side++) { struct Node* child = side ? queue[i]->right : queue[i]->left; if (!child) continue; for (int seen = 0; seen < tail; seen++) if (queue[seen] == child) { fputs("null,\\"error\\":", out); json_string(out, "Returned tree must not reach a node twice."); free(queue); free(levelEnd); return; } if (tail == capacity) { struct Node** grownQueue = realloc(queue, 2 * capacity * sizeof(*queue)); if (grownQueue) queue = grownQueue; int* grownEnds = grownQueue ? realloc(levelEnd, 2 * capacity * sizeof(*levelEnd)) : NULL; if (grownEnds) levelEnd = grownEnds; if (!grownQueue || !grownEnds) { free(queue); free(levelEnd); fputs("null,\\"error\\":", out); json_string(out, "Out of memory while checking next pointers."); return; } capacity *= 2; } queue[tail++] = child; } } levelEnd[levels++] = end; head = end; } fputc('[', out); for (int level = 0, start = 0; level < levels; start = levelEnd[level++]) { if (level) fputc(',', out); fputc('[', out); for (int i = start; i < levelEnd[level]; i++) { if (i > start) fputc(',', out); fprintf(out, "%d", queue[i]->val); } fputc(']', out); } fputc(']', out); free(queue); free(levelEnd); }
static void json_quad_tree_visit(FILE* out, struct Node* node, int* printed) { if (!node) return; if ((*printed)++) fputc(',', out); fprintf(out, "[%d,%d]", node->isLeaf ? 1 : 0, node->isLeaf ? (node->val ? 1 : 0) : 1); if (!node->isLeaf) { json_quad_tree_visit(out, node->topLeft, printed); json_quad_tree_visit(out, node->topRight, printed); json_quad_tree_visit(out, node->bottomLeft, printed); json_quad_tree_visit(out, node->bottomRight, printed); } }
struct QuadTreePath { struct Node* node; const struct QuadTreePath* parent; };
static const char* quad_tree_error(struct Node* node, const struct QuadTreePath* ancestors, int* visited) { if (!node) return NULL; for (const struct QuadTreePath* path = ancestors; path; path = path->parent) if (path->node == node) return "Returned tree must not contain a cycle."; if (++*visited > ${MAX_QUAD_TREE_NODES}) return "Returned quad tree must not expand to more than ${MAX_QUAD_TREE_NODES} nodes."; if (node->isLeaf) return NULL; struct QuadTreePath current = {node, ancestors}; struct Node* children[] = {node->topLeft, node->topRight, node->bottomLeft, node->bottomRight}; for (int i = 0; i < 4; i++) { const char* error = quad_tree_error(children[i], &current, visited); if (error) return error; } return NULL; }
static void json_quad_tree(FILE* out, struct Node* root) { int visited = 0; const char* error = quad_tree_error(root, NULL, &visited); if (error) { fputs("null,\\"error\\":", out); json_string(out, error); return; } int printed = 0; fputc('[', out); json_quad_tree_visit(out, root, &printed); fputc(']', out); }
${candidateCode}
int main(void) {
  /* Results go to a buffer printed after the last case, as in C++ and Java,
     so whatever the answer prints stays ahead of the JSON. */
  char* harnessResults = NULL;
  size_t harnessResultsSize = 0;
  FILE* harnessOut = open_memstream(&harnessResults, &harnessResultsSize);
  if (!harnessOut) exit(EXIT_FAILURE);
  /* An answer that calls wprintf leaves stdout wide-oriented, where byte
     output is dropped, so the case markers and the JSON go through a stream
     of the harness's own on the stdout descriptor. */
  FILE* harnessStdout = fdopen(1, "w");
  if (!harnessStdout) exit(EXIT_FAILURE);
  fputs("{\\"results\\":[", harnessOut);
${markedCases(
  spec.cases.map((testCase, index) => cCase(spec, testCase, index)),
  `  fflush(stdout); fputs(${CASE_END_LITERAL}, harnessStdout); fflush(harnessStdout);`,
)}
  fputs("]}", harnessOut);
  if (fclose(harnessOut)) exit(EXIT_FAILURE);
  /* Closing the stream closes descriptor 1, and reopening stdout on /dev/null
     takes the descriptor back: what an atexit handler prints is dropped
     rather than trailing the JSON, and a file the answer opens gets its own
     descriptor. A failed reopen is not an error: the results are already out,
     and a failing exit status would discard them. */
  if (fwrite(harnessResults, 1, harnessResultsSize, harnessStdout) != harnessResultsSize || fclose(harnessStdout)) exit(EXIT_FAILURE);
  if (!freopen("/dev/null", "w", stdout)) {}
  free(harnessResults);
  return 0;
}`;
}

export const ORIGINAL_TREE_NODE_ERROR =
  "Returned ancestor must be an original input node.";

export function requiresOriginalTreeNode(spec) {
  return (
    spec.outputType === "binaryTree" && spec.argTypes?.includes("treeNodeValue")
  );
}

function originalTreeRoot(spec) {
  const index = spec.nodeRefRootParam ?? 0;
  return { index, name: spec.paramNames[index] };
}

function cCase(spec, testCase, index) {
  const originalRoot = originalTreeRoot(spec);
  const declarations = spec.paramTypes
    .map((type, paramIndex) => cDeclaration(spec, testCase, type, paramIndex))
    .join("\n");
  return `  ${index ? 'fputs(",", harnessOut);' : ""}
  do {
${declarations}
    ${
      spec.originalTreeNodeError
        ? `int originalTreeSize = 0;
    struct TreeNode** originalTreeNodes = calloc(${Math.max(1, testCase.input[originalRoot.index].length)}, sizeof(*originalTreeNodes));
    if (!originalTreeNodes) exit(EXIT_FAILURE);
    if (${originalRoot.name}) originalTreeNodes[originalTreeSize++] = ${originalRoot.name};
    for (int i = 0; i < originalTreeSize; i++) {
      struct TreeNode* node = originalTreeNodes[i];
      if (node->left) originalTreeNodes[originalTreeSize++] = node->left;
      if (node->right) originalTreeNodes[originalTreeSize++] = node->right;
    }`
        : ""
    }
    int returnSize = 0;
    int* returnColumnSizes = NULL;
    clock_t start = clock();
    ${cCall(spec)}
    double elapsed = (double)(clock() - start) * 1000.0 / CLOCKS_PER_SEC;
    fputs("{\\"actual\\":", harnessOut);
    ${cPrintActual(spec)}
    fprintf(harnessOut, ",\\"timeMs\\":%.3f}", elapsed);
  } while (0);`;
}

function cCall(spec) {
  const callArgs = cCallArgs(spec).join(", ");
  if (Number.isInteger(spec.outputPrefixParam)) {
    return `int actualSize = ${spec.entry}(${callArgs});`;
  }
  if (spec.returnType === "void") return `${spec.entry}(${callArgs});`;
  return `${cReturnDeclaration(spec.returnType)} actual = ${spec.entry}(${callArgs});`;
}

function cCallArgs(spec) {
  const args = [];
  spec.paramNames.forEach((name, index) => {
    if (spec.argTypes?.[index] === "cyclePos") return;
    const type = spec.paramTypes[index];
    args.push(name);
    if (cNeedsSize(type)) args.push(`${name}Size`);
    if (type.endsWith("[][]") || /^list<list<.+>>$/.test(type))
      args.push(`${name}ColSize`);
  });
  if (spec.returnType.endsWith("[]") || /^list<.+>$/.test(spec.returnType))
    args.push("&returnSize");
  if (
    spec.returnType.endsWith("[][]") ||
    /^list<list<.+>>$/.test(spec.returnType)
  )
    args.push("&returnColumnSizes");
  return args;
}

function cReturnDeclaration(type) {
  return compilerType(type, "c");
}

function cPrintActual(spec) {
  const name = Number.isInteger(spec.outputParam)
    ? spec.paramNames[spec.outputParam]
    : "actual";
  const type = Number.isInteger(spec.outputParam)
    ? spec.paramTypes[spec.outputParam]
    : spec.returnType;
  if (Number.isInteger(spec.outputPrefixParam)) {
    const prefixName = spec.paramNames[spec.outputPrefixParam];
    return `if (actualSize < 0 || actualSize > ${prefixName}Size) { fputs("null,\\"error\\":", harnessOut); json_string(harnessOut, "Return value must be an integer length for the kept prefix."); } else { json_int_array(harnessOut, ${prefixName}, actualSize); }`;
  }
  if (spec.outputType === "linkedList")
    return `json_list(harnessOut, ${name});`;
  if (spec.outputType === "binaryTree") {
    if (spec.originalTreeNodeError)
      return `bool original = false;
    for (int i = 0; i < originalTreeSize; i++) if (originalTreeNodes[i] == ${name}) { original = true; break; }
    free(originalTreeNodes);
    if (${name} && !original) { fputs("null,\\\"error\\\":", harnessOut); json_string(harnessOut, ${JSON.stringify(spec.originalTreeNodeError)}); }
    else json_tree(harnessOut, ${name});`;
    return `json_tree(harnessOut, ${name});`;
  }
  if (spec.outputType === "randomList")
    return `json_random_list(harnessOut, ${name});`;
  if (spec.outputType === "graphNode")
    return `json_graph(harnessOut, ${name});`;
  if (spec.outputType === "nextTree")
    return `json_next_tree(harnessOut, ${name});`;
  if (spec.outputType === "quadTree")
    return `json_quad_tree(harnessOut, ${name});`;
  if (type === "boolean")
    return `fputs(${name} ? "true" : "false", harnessOut);`;
  if (type === "integer") return `fprintf(harnessOut, "%d", ${name});`;
  if (type === "double") return `json_double(harnessOut, ${name});`;
  if (type === "string") return `json_string(harnessOut, ${name});`;
  if (type === "integer[]" || type === "list<integer>")
    return `json_int_array(harnessOut, ${name}, ${Number.isInteger(spec.outputParam) ? `${name}Size` : "returnSize"});`;
  if (type === "double[]" || type === "list<double>")
    return `json_double_array(harnessOut, ${name}, ${Number.isInteger(spec.outputParam) ? `${name}Size` : "returnSize"});`;
  if (type === "string[]" || type === "list<string>")
    return `json_string_array(harnessOut, ${name}, ${Number.isInteger(spec.outputParam) ? `${name}Size` : "returnSize"});`;
  if (type === "integer[][]" || type === "list<list<integer>>")
    return `json_int_matrix(harnessOut, ${name}, ${Number.isInteger(spec.outputParam) ? `${name}Size` : "returnSize"}, ${Number.isInteger(spec.outputParam) ? `${name}ColSize` : "returnColumnSizes"});`;
  if (type === "character[][]")
    return `json_char_matrix(harnessOut, ${name}, ${name}Size, ${name}ColSize);`;
  if (type === "list<list<string>>")
    return `json_string_matrix(harnessOut, ${name}, returnSize, returnColumnSizes);`;
  if (type === "ListNode") return `json_list(harnessOut, ${name});`;
  if (type === "TreeNode") return `json_tree(harnessOut, ${name});`;
  return `fputs("null", harnessOut);`;
}

function cppHarness(spec, candidateCode) {
  return `${cppPrelude()}
${candidateCode}
int main() {
  vector<string> results;
${markedCases(
  spec.cases.map((testCase, index) => cppCase(spec, testCase, index)),
  "  codetrial_harness::endCase();",
)}
  return codetrial_harness::writeHarnessResults(results);
}`;
}

function cppPrelude() {
  return `#include <algorithm>
#include <array>
#include <chrono>
#include <climits>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <deque>
#include <functional>
#include <iomanip>
#include <iostream>
#include <limits>
#include <list>
#include <map>
#include <numeric>
#include <optional>
#include <queue>
#include <set>
#include <sstream>
#include <stack>
#include <stdexcept>
#include <string>
#include <tuple>
#include <unordered_map>
#include <unordered_set>
#include <utility>
#include <vector>
using namespace std;
struct ListNode { int val; ListNode* next; ListNode(int x=0, ListNode* n=nullptr): val(x), next(n) {} };
struct TreeNode { int val; TreeNode* left; TreeNode* right; TreeNode(int x=0): val(x), left(nullptr), right(nullptr) {} TreeNode(int x, TreeNode* l, TreeNode* r): val(x), left(l), right(r) {} };
class Node { public: int val; bool isLeaf; Node* next; Node* random; vector<Node*> neighbors; Node* left; Node* right; Node* topLeft; Node* topRight; Node* bottomLeft; Node* bottomRight; Node(int x=0): val(x), isLeaf(false), next(nullptr), random(nullptr), left(nullptr), right(nullptr), topLeft(nullptr), topRight(nullptr), bottomLeft(nullptr), bottomRight(nullptr) {} Node(int x, bool leaf): Node(x) { isLeaf = leaf; } Node(bool x, bool leaf): Node(x ? 1 : 0, leaf) {} Node(int x, vector<Node*> n): Node(x) { neighbors = n; } Node(int x, Node* l, Node* r, Node* n): Node(x) { next = n; left = l; right = r; } Node(int x, bool leaf, Node* tl, Node* tr, Node* bl, Node* br): Node(x, leaf) { topLeft = tl; topRight = tr; bottomLeft = bl; bottomRight = br; } Node(bool x, bool leaf, Node* tl, Node* tr, Node* bl, Node* br): Node(x ? 1 : 0, leaf, tl, tr, bl, br) {} };
set<Node*> originalRandomNodes;
set<Node*> originalGraphNodes;
string jsonEscape(const string& value) { ostringstream out; out << '"'; for (unsigned char c : value) { if (c == '\\\\' || c == '"') { out << '\\\\' << c; } else if (c < 0x20) { out << "\\\\u" << hex << setw(4) << setfill('0') << (int)c << dec; } else { out << c; } } out << '"'; return out.str(); }
string toJson(bool value) { return value ? "true" : "false"; }
string toJson(char value) { return jsonEscape(string(1, value)); }
string toJson(int value) { return to_string(value); }
string toJson(double value) { if (!isfinite(value)) return "null"; ostringstream out; out << setprecision(17) << value; return out.str(); }
string toJson(const string& value) { return jsonEscape(value); }
template<class T> string toJson(const vector<T>& values) { string out = "["; for (size_t i = 0; i < values.size(); ++i) { if (i) out += ","; out += toJson(values[i]); } return out + "]"; }
string toJson(ListNode* node) { vector<int> values; set<ListNode*> seen; while (node) { if (!seen.insert(node).second) throw runtime_error("Returned list must not reach a node twice."); values.push_back(node->val); node = node->next; } return toJson(values); }
string toJson(TreeNode* root) { if (!root) return "[]"; vector<string> values; set<TreeNode*> seen; queue<TreeNode*> q; q.push(root); while (!q.empty()) { auto* node = q.front(); q.pop(); if (!node) { values.push_back("null"); continue; } if (!seen.insert(node).second) throw runtime_error("Returned tree must not reach a node twice."); values.push_back(to_string(node->val)); q.push(node->left); q.push(node->right); } while (!values.empty() && values.back() == "null") values.pop_back(); string out = "["; for (size_t i = 0; i < values.size(); ++i) { if (i) out += ","; out += values[i]; } return out + "]"; }
ListNode* listNode(vector<int> values) { ListNode dummy; auto* tail = &dummy; for (int value : values) { tail->next = new ListNode(value); tail = tail->next; } return dummy.next; }
ListNode* listNode(vector<int> values, int pos) { ListNode* head = listNode(values); vector<ListNode*> nodes; for (auto* node = head; node; node = node->next) nodes.push_back(node); if (pos >= 0 && pos < (int)nodes.size() && !nodes.empty()) nodes.back()->next = nodes[pos]; return head; }
TreeNode* treeNode(vector<optional<int>> values) { if (values.empty() || !values[0]) return nullptr; auto* root = new TreeNode(*values[0]); queue<TreeNode*> q; q.push(root); size_t i = 1; while (!q.empty() && i < values.size()) { auto* node = q.front(); q.pop(); if (i < values.size() && values[i]) { node->left = new TreeNode(*values[i]); q.push(node->left); } ++i; if (i < values.size() && values[i]) { node->right = new TreeNode(*values[i]); q.push(node->right); } ++i; } return root; }
TreeNode* findTreeNode(TreeNode* root, int value) { queue<TreeNode*> q; if (root) q.push(root); while (!q.empty()) { auto* node = q.front(); q.pop(); if (node->val == value) return node; if (node->left) q.push(node->left); if (node->right) q.push(node->right); } throw runtime_error("Could not find tree node value " + std::to_string(value) + "."); }
Node* randomList(vector<pair<int, optional<int>>> items) { vector<Node*> nodes; for (auto item : items) nodes.push_back(new Node(item.first)); originalRandomNodes = set<Node*>(nodes.begin(), nodes.end()); for (size_t i = 0; i < nodes.size(); ++i) { nodes[i]->next = i + 1 < nodes.size() ? nodes[i + 1] : nullptr; if (items[i].second) nodes[i]->random = nodes[*items[i].second]; } return nodes.empty() ? nullptr : nodes[0]; }
string randomListToJson(Node* node) { vector<Node*> nodes; map<Node*, int> index; set<Node*> seen; for (auto* cur = node; cur; cur = cur->next) { if (!seen.insert(cur).second) throw runtime_error("Returned list must not reach a node twice."); if (originalRandomNodes.count(cur)) throw runtime_error("Returned list must be a deep copy."); index[cur] = nodes.size(); nodes.push_back(cur); } string out = "["; for (size_t i = 0; i < nodes.size(); ++i) { if (i) out += ","; if (nodes[i]->random && !index.count(nodes[i]->random)) throw runtime_error("Returned random pointer must stay inside the copied list."); out += "[" + to_string(nodes[i]->val) + "," + (nodes[i]->random ? to_string(index[nodes[i]->random]) : string("null")) + "]"; } return out + "]"; }
Node* graphNode(vector<vector<int>> adjacency) { if (adjacency.empty()) { originalGraphNodes.clear(); return nullptr; } vector<Node*> nodes; for (size_t i = 0; i < adjacency.size(); ++i) nodes.push_back(new Node(i + 1)); originalGraphNodes = set<Node*>(nodes.begin(), nodes.end()); for (size_t i = 0; i < adjacency.size(); ++i) for (int value : adjacency[i]) nodes[i]->neighbors.push_back(nodes[value - 1]); return nodes[0]; }
string graphToJson(Node* node) { if (!node) return "[]"; map<int, Node*> byValue; queue<Node*> q; q.push(node); while (!q.empty()) { auto* cur = q.front(); q.pop(); if (originalGraphNodes.count(cur)) throw runtime_error("Returned graph must be a deep copy."); if (byValue.count(cur->val)) { if (byValue.at(cur->val) != cur) throw runtime_error("Returned graph must not contain distinct nodes with the same ID."); continue; } byValue[cur->val] = cur; for (auto* next : cur->neighbors) { if (!next) throw runtime_error("Returned graph has a NULL neighbor."); q.push(next); } } if (node->val != 1) throw runtime_error("Returned graph must start at node 1."); string out = "["; bool first = true; for (auto& [value, cur] : byValue) { if (!first) out += ","; first = false; vector<int> neighbors; for (auto* next : cur->neighbors) neighbors.push_back(next->val); sort(neighbors.begin(), neighbors.end()); out += toJson(neighbors); } return out + "]"; }
Node* nextTree(vector<optional<int>> values) { if (values.empty() || !values[0]) return nullptr; auto* root = new Node(*values[0]); queue<Node*> q; q.push(root); size_t i = 1; while (!q.empty() && i < values.size()) { auto* node = q.front(); q.pop(); if (i < values.size() && values[i]) { node->left = new Node(*values[i]); q.push(node->left); } ++i; if (i < values.size() && values[i]) { node->right = new Node(*values[i]); q.push(node->right); } ++i; } return root; }
string nextTreeToJson(Node* root) { vector<string> levels; queue<Node*> q; unordered_set<Node*> seen; if (root) q.push(root); while (!q.empty()) { size_t count = q.size(); vector<Node*> level; for (size_t i = 0; i < count; ++i) { auto* node = q.front(); q.pop(); if (!seen.insert(node).second) throw runtime_error("Returned tree must not reach a node twice."); level.push_back(node); if (node->left) q.push(node->left); if (node->right) q.push(node->right); } vector<int> row; for (size_t i = 0; i < level.size(); ++i) { if (level[i]->next != (i + 1 < level.size() ? level[i + 1] : nullptr)) throw runtime_error("next pointers do not match the tree level order."); row.push_back(level[i]->val); } levels.push_back(toJson(row)); } string out = "["; for (size_t i = 0; i < levels.size(); ++i) { if (i) out += ","; out += levels[i]; } return out + "]"; }
string quadTreeToJson(Node* root) { vector<string> rows; unordered_set<Node*> ancestors; function<void(Node*)> visit = [&](Node* node) { if (!node) return; if (!ancestors.insert(node).second) throw runtime_error("Returned tree must not contain a cycle."); if (rows.size() >= ${MAX_QUAD_TREE_NODES}) throw runtime_error("Returned quad tree must not expand to more than ${MAX_QUAD_TREE_NODES} nodes."); rows.push_back("[" + to_string(node->isLeaf ? 1 : 0) + "," + to_string(node->isLeaf ? (node->val ? 1 : 0) : 1) + "]"); if (!node->isLeaf) { visit(node->topLeft); visit(node->topRight); visit(node->bottomLeft); visit(node->bottomRight); } ancestors.erase(node); }; visit(root); string out = "["; for (size_t i = 0; i < rows.size(); ++i) { if (i) out += ","; out += rows[i]; } return out + "]"; }
// Harness helpers stay out of the global namespace an answer defines names in.
namespace codetrial_harness {
// POSIX: <cstdio> declares fdopen only where the toolchain turns on its POSIX
// extensions.
extern "C" FILE* fdopen(int, const char*);
string jsonFragments(const vector<string>& values) { string out = "["; for (size_t i = 0; i < values.size(); ++i) { if (i) out += ","; out += values[i]; } return out + "]"; }
// An answer that printed wide text left stdout wide-oriented, where the bytes
// cout writes are dropped, so the case markers and the JSON go through a stream
// of the harness's own on the stdout descriptor. No dup: an answer's global named
// dup takes that C symbol.
FILE* harnessOut() { static FILE* out = fdopen(1, "w"); if (!out) exit(EXIT_FAILURE); return out; }
// The marker follows whatever the answer's streams still hold.
void endCase() { cout.flush(); wcout.flush(); fflush(stdout); fputs(${CASE_END_LITERAL}, harnessOut()); fflush(harnessOut()); }
// Closing the stream closes descriptor 1, and reopening stdout on /dev/null takes
// the descriptor back: what an atexit handler or a static destructor prints is
// dropped rather than trailing the JSON, and a file the answer opens gets its own
// descriptor. A failed reopen is not an error: the results are already out.
int writeHarnessResults(const vector<string>& results) { string json = "{\\"results\\":" + jsonFragments(results) + "}"; FILE* out = harnessOut(); bool written = fwrite(json.data(), 1, json.size(), out) == json.size(); bool closed = fclose(out) == 0; if (!freopen("/dev/null", "w", stdout)) {} return closed && written ? 0 : 1; }
}`;
}

function cppClassHarness(spec, candidateCode) {
  return `${cppPrelude()}
${candidateCode}
int main() {
  vector<string> results;
${markedCases(
  spec.cases.map((testCase) => cppClassCase(spec, testCase)),
  "  codetrial_harness::endCase();",
)}
  return codetrial_harness::writeHarnessResults(results);
}`;
}

function cppCase(spec, testCase) {
  const originalRoot = originalTreeRoot(spec);
  const declarations = spec.paramTypes
    .map((type, paramIndex) => cppDeclaration(spec, testCase, type, paramIndex))
    .join("\n");
  const callArgs = callParamNames(spec).join(", ");
  const output = cppActualExpression(spec);
  const call = Number.isInteger(spec.outputPrefixParam)
    ? `auto outputSize = solution.${spec.entry}(${callArgs});\n    ${cppPrefixGuard(spec, "outputSize")}\n    auto actual = ${cppPrefixExpression(spec, "outputSize")};`
    : spec.returnType === "void"
      ? `solution.${spec.entry}(${callArgs});\n    auto actual = ${output};`
      : `auto actual = solution.${spec.entry}(${callArgs});`;
  return `  try {
${declarations}
    ${
      spec.originalTreeNodeError
        ? `std::vector<TreeNode*> originalTreeNodes;
    if (${originalRoot.name}) originalTreeNodes.push_back(${originalRoot.name});
    for (size_t i = 0; i < originalTreeNodes.size(); i++) {
      auto* node = originalTreeNodes[i];
      if (node->left) originalTreeNodes.push_back(node->left);
      if (node->right) originalTreeNodes.push_back(node->right);
    }`
        : ""
    }
    Solution solution;
    auto start = chrono::steady_clock::now();
    ${call}
    auto elapsed = chrono::duration<double, milli>(chrono::steady_clock::now() - start).count();
    ${
      spec.originalTreeNodeError
        ? `bool original = false;
    for (size_t i = 0; i < originalTreeNodes.size(); i++) {
      if (originalTreeNodes[i] == actual) { original = true; break; }
    }
    if (actual && !original) throw runtime_error(${JSON.stringify(spec.originalTreeNodeError)});`
        : ""
    }
    results.push_back("{\\"actual\\":" + ${cppJsonExpression(spec, "actual")} + ",\\"timeMs\\":" + toJson(elapsed) + "}");
  } catch (const exception& error) {
    results.push_back("{\\"error\\":" + jsonEscape(error.what()) + ",\\"timeMs\\":0}");
  }`;
}

function cppClassCase(spec, testCase) {
  const [methods, argsList] = testCase.input;
  return `  try {
    auto start = chrono::steady_clock::now();
    ${cppClassConstructorDeclarations(spec, argsList[0]).join("\n    ")}
    ${spec.className} instance{${cppClassArgs(argsList[0], spec.constructorArgTypes).join(", ")}};
    vector<string> actual;
    actual.push_back("null");
${methods
  .slice(1)
  .map((method, index) =>
    cppClassMethodCall(
      method,
      argsList[index + 1],
      classReturnType(spec, testCase, method, index + 1),
    ),
  )
  .join("\n")}
    auto elapsed = chrono::duration<double, milli>(chrono::steady_clock::now() - start).count();
    results.push_back("{\\"actual\\":" + codetrial_harness::jsonFragments(actual) + ",\\"timeMs\\":" + toJson(elapsed) + "}");
  } catch (const exception& error) {
    results.push_back("{\\"error\\":" + jsonEscape(error.what()) + ",\\"timeMs\\":0}");
  }`;
}

function cppClassMethodCall(method, args, returnType) {
  const call = `instance.${method}(${(args || []).map((value) => cppClassLiteral(value)).join(", ")})`;
  return returnType === "void"
    ? `    ${call};\n    actual.push_back("null");`
    : `    actual.push_back(toJson(${call}));`;
}

function classReturnType(spec, testCase, method, index) {
  // Keyed by method name, which is the one shape `posed` in
  // scripts/problem_bank/rules.py emits. The fallback reads the expected value
  // instead, and is wrong for a candidate-authored case that has none, so it
  // stays only for a judge generated before the field existed.
  if (spec.methodReturnTypes && typeof spec.methodReturnTypes === "object")
    return spec.methodReturnTypes[method] || "value";
  return testCase.expected?.[index] === null ? "void" : "value";
}

function cppClassConstructorDeclarations(spec, args) {
  if (!spec.constructorArgTypes) return [];
  return spec.constructorArgTypes
    .map((type, index) => {
      if (type === "binaryTree")
        return `TreeNode* constructorArg${index} = ${treeNodeLiteral(args[index], "cpp")};`;
      return "";
    })
    .filter(Boolean);
}

function cppClassArgs(args, argTypes) {
  return (args || []).map((value, index) => {
    if (argTypes?.[index] === "binaryTree") return `constructorArg${index}`;
    return cppClassLiteral(value);
  });
}

function cppClassLiteral(value) {
  if (typeof value === "string") return nativeLiteral(value, "string", "cpp");
  if (typeof value === "boolean") return nativeLiteral(value, "boolean", "cpp");
  if (Number.isInteger(value)) return nativeLiteral(value, "integer", "cpp");
  if (typeof value === "number") return nativeLiteral(value, "double", "cpp");
  if (Array.isArray(value)) return nativeLiteral(value, "integer[]", "cpp");
  if (value === null) return "nullptr";
  throw new Error(`Unsupported C++ class literal: ${JSON.stringify(value)}`);
}

function cppActualExpression(spec) {
  if (Number.isInteger(spec.outputParam))
    return spec.paramNames[spec.outputParam];
  return "actual";
}

function cppPrefixExpression(spec, lengthName) {
  if (Number.isInteger(spec.outputPrefixParam)) {
    const name = spec.paramNames[spec.outputPrefixParam];
    return `vector(${name}.begin(), ${name}.begin() + ${lengthName})`;
  }
  return lengthName;
}

function cppPrefixGuard(spec, lengthName) {
  const name = spec.paramNames[spec.outputPrefixParam];
  return `if (${lengthName} < 0 || ${lengthName} > (int)${name}.size()) throw runtime_error("Return value must be an integer length for the kept prefix.");`;
}

/// The Java harnesses below stay on Java 8 syntax, which is why `jsonAny` tests
/// types with a plain `instanceof` and a cast rather than the pattern matching
/// that reads better. Compiler Explorer runs a current JDK, so the modern form
/// worked there, but it needs javac 16 to compile and every machine with an
/// older one skipped the harness test instead of running it. The generated code
/// is never read by a candidate, so the plainer form costs nothing and keeps
/// the test runnable wherever a JDK exists.
function javaHarness(spec, candidateCode) {
  candidateCode = candidateCode.replace(
    /\bpublic(?=\s+class\s+Solution\b)/g,
    "",
  );
  return `import java.util.*;
class ListNode { int val; ListNode next; ListNode() { this(0, null); } ListNode(int val) { this(val, null); } ListNode(int val, ListNode next) { this.val = val; this.next = next; } }
class TreeNode { int val; TreeNode left; TreeNode right; TreeNode() { this(0, null, null); } TreeNode(int val) { this(val, null, null); } TreeNode(int val, TreeNode left, TreeNode right) { this.val = val; this.left = left; this.right = right; } }
class Node { public int val; public boolean isLeaf; public Node next; public Node random; public List<Node> neighbors; public Node left; public Node right; public Node topLeft; public Node topRight; public Node bottomLeft; public Node bottomRight; public Node() { this(0); } public Node(int val) { this.val = val; this.neighbors = new ArrayList<>(); } public Node(int val, boolean isLeaf) { this(val); this.isLeaf = isLeaf; } public Node(boolean val, boolean isLeaf) { this(val ? 1 : 0, isLeaf); } public Node(int val, ArrayList<Node> neighbors) { this.val = val; this.neighbors = neighbors; } public Node(int val, Node left, Node right, Node next) { this(val); this.left = left; this.right = right; this.next = next; } public Node(int val, boolean isLeaf, Node topLeft, Node topRight, Node bottomLeft, Node bottomRight) { this(val, isLeaf); this.topLeft = topLeft; this.topRight = topRight; this.bottomLeft = bottomLeft; this.bottomRight = bottomRight; } public Node(boolean val, boolean isLeaf, Node topLeft, Node topRight, Node bottomLeft, Node bottomRight) { this(val ? 1 : 0, isLeaf, topLeft, topRight, bottomLeft, bottomRight); } }
${candidateCode}
class Main {
  private static final class HarnessCheck extends java.lang.RuntimeException {
    HarnessCheck(String message) { super(message); }
    @java.lang.Override public String toString() { return getMessage(); }
  }
  static Set<Node> originalRandomNodes = new HashSet<>();
  static Set<Node> originalGraphNodes = new HashSet<>();
  static String json(String value) { StringBuilder out = new StringBuilder("\\""); for (char c : value.toCharArray()) { if (c == '\\\\' || c == '"') out.append('\\\\').append(c); else if (c < 0x20) out.append(String.format("\\\\u%04x", (int) c)); else out.append(c); } return out.append('"').toString(); }
  static String json(boolean value) { return value ? "true" : "false"; }
  static String json(int value) { return String.valueOf(value); }
  static String json(double value) { return Double.isFinite(value) ? String.valueOf(value) : "null"; }
  static String json(int[] values) { StringJoiner out = new StringJoiner(",", "[", "]"); for (int value : values) out.add(json(value)); return out.toString(); }
  static String json(double[] values) { StringJoiner out = new StringJoiner(",", "[", "]"); for (double value : values) out.add(json(value)); return out.toString(); }
  static String json(String[] values) { StringJoiner out = new StringJoiner(",", "[", "]"); for (String value : values) out.add(json(value)); return out.toString(); }
  static String json(char[][] values) { StringJoiner out = new StringJoiner(",", "[", "]"); for (char[] row : values) { StringJoiner inner = new StringJoiner(",", "[", "]"); for (char value : row) inner.add(json(String.valueOf(value))); out.add(inner.toString()); } return out.toString(); }
  static String json(int[][] values) { StringJoiner out = new StringJoiner(",", "[", "]"); for (int[] row : values) out.add(json(row)); return out.toString(); }
  static String json(List<?> values) { StringJoiner out = new StringJoiner(",", "[", "]"); for (Object value : values) out.add(jsonAny(value)); return out.toString(); }
  static String jsonAny(Object value) { if (value == null) return "null"; if (value instanceof String) return json((String) value); if (value instanceof Integer) return json((Integer) value); if (value instanceof Double) return json((Double) value); if (value instanceof Boolean) return json((Boolean) value); if (value instanceof int[]) return json((int[]) value); if (value instanceof double[]) return json((double[]) value); if (value instanceof String[]) return json((String[]) value); if (value instanceof char[][]) return json((char[][]) value); if (value instanceof int[][]) return json((int[][]) value); if (value instanceof List<?>) return json((List<?>) value); if (value instanceof ListNode) return json((ListNode) value); if (value instanceof TreeNode) return json((TreeNode) value); return json(String.valueOf(value)); }
  static String json(ListNode node) { ArrayList<Integer> values = new ArrayList<>(); HashSet<ListNode> seen = new HashSet<>(); while (node != null) { if (!seen.add(node)) throw new HarnessCheck("Returned list must not reach a node twice."); values.add(node.val); node = node.next; } return json(values); }
  static String json(TreeNode root) { if (root == null) return "[]"; ArrayList<String> values = new ArrayList<>(); HashSet<TreeNode> seen = new HashSet<>(); LinkedList<TreeNode> q = new LinkedList<>(); q.add(root); while (!q.isEmpty()) { TreeNode node = q.remove(); if (node == null) { values.add("null"); continue; } if (!seen.add(node)) throw new HarnessCheck("Returned tree must not reach a node twice."); values.add(String.valueOf(node.val)); q.add(node.left); q.add(node.right); } while (!values.isEmpty() && values.get(values.size() - 1).equals("null")) values.remove(values.size() - 1); return "[" + String.join(",", values) + "]"; }
  static ListNode listNode(int[] values) { ListNode dummy = new ListNode(0), tail = dummy; for (int value : values) { tail.next = new ListNode(value); tail = tail.next; } return dummy.next; }
  static ListNode listNode(int[] values, int pos) { ListNode head = listNode(values); ArrayList<ListNode> nodes = new ArrayList<>(); for (ListNode node = head; node != null; node = node.next) nodes.add(node); if (pos >= 0 && pos < nodes.size() && !nodes.isEmpty()) nodes.get(nodes.size() - 1).next = nodes.get(pos); return head; }
  static TreeNode treeNode(Integer[] values) { if (values.length == 0 || values[0] == null) return null; TreeNode root = new TreeNode(values[0]); ArrayDeque<TreeNode> q = new ArrayDeque<>(); q.add(root); int i = 1; while (!q.isEmpty() && i < values.length) { TreeNode node = q.remove(); if (i < values.length && values[i] != null) { node.left = new TreeNode(values[i]); q.add(node.left); } i++; if (i < values.length && values[i] != null) { node.right = new TreeNode(values[i]); q.add(node.right); } i++; } return root; }
  static TreeNode findTreeNode(TreeNode root, int value) { ArrayDeque<TreeNode> q = new ArrayDeque<>(); if (root != null) q.add(root); while (!q.isEmpty()) { TreeNode node = q.remove(); if (node.val == value) return node; if (node.left != null) q.add(node.left); if (node.right != null) q.add(node.right); } throw new HarnessCheck("Could not find tree node value " + value + "."); }
  static Node randomList(int[][] items) { ArrayList<Node> nodes = new ArrayList<>(); for (int[] item : items) nodes.add(new Node(item[0])); originalRandomNodes = new HashSet<>(nodes); for (int i = 0; i < nodes.size(); i++) { nodes.get(i).next = i + 1 < nodes.size() ? nodes.get(i + 1) : null; if (items[i][1] >= 0) nodes.get(i).random = nodes.get(items[i][1]); } return nodes.isEmpty() ? null : nodes.get(0); }
  static String randomListJson(Node node) { ArrayList<Node> nodes = new ArrayList<>(); HashMap<Node, Integer> index = new HashMap<>(); HashSet<Node> seen = new HashSet<>(); for (Node cur = node; cur != null; cur = cur.next) { if (!seen.add(cur)) throw new HarnessCheck("Returned list must not reach a node twice."); if (originalRandomNodes.contains(cur)) throw new HarnessCheck("Returned list must be a deep copy."); index.put(cur, nodes.size()); nodes.add(cur); } StringJoiner out = new StringJoiner(",", "[", "]"); for (Node cur : nodes) { if (cur.random != null && !index.containsKey(cur.random)) throw new HarnessCheck("Returned random pointer must stay inside the copied list."); out.add("[" + cur.val + "," + (cur.random == null ? "null" : index.get(cur.random)) + "]"); } return out.toString(); }
  static Node graphNode(int[][] adjacency) { if (adjacency.length == 0) { originalGraphNodes = new HashSet<>(); return null; } ArrayList<Node> nodes = new ArrayList<>(); for (int i = 0; i < adjacency.length; i++) nodes.add(new Node(i + 1)); originalGraphNodes = new HashSet<>(nodes); for (int i = 0; i < adjacency.length; i++) for (int value : adjacency[i]) nodes.get(i).neighbors.add(nodes.get(value - 1)); return nodes.get(0); }
  static List<Node> neighborsOf(Node node) { return node.neighbors == null ? Collections.<Node>emptyList() : node.neighbors; }
  static String graphJson(Node node) { if (node == null) return "[]"; TreeMap<Integer, Node> byValue = new TreeMap<>(); ArrayDeque<Node> q = new ArrayDeque<>(); q.add(node); while (!q.isEmpty()) { Node cur = q.remove(); if (originalGraphNodes.contains(cur)) throw new HarnessCheck("Returned graph must be a deep copy."); if (byValue.containsKey(cur.val)) { if (byValue.get(cur.val) != cur) throw new HarnessCheck("Returned graph must not contain distinct nodes with the same ID."); continue; } byValue.put(cur.val, cur); for (Node next : neighborsOf(cur)) { if (next == null) throw new HarnessCheck("Returned graph has a NULL neighbor."); q.add(next); } } if (node.val != 1) throw new HarnessCheck("Returned graph must start at node 1."); StringJoiner out = new StringJoiner(",", "[", "]"); for (Node cur : byValue.values()) { ArrayList<Integer> row = new ArrayList<>(); for (Node next : neighborsOf(cur)) row.add(next.val); Collections.sort(row); out.add(json(row)); } return out.toString(); }
  static Node nextTree(Integer[] values) { if (values.length == 0 || values[0] == null) return null; Node root = new Node(values[0]); ArrayDeque<Node> q = new ArrayDeque<>(); q.add(root); int i = 1; while (!q.isEmpty() && i < values.length) { Node node = q.remove(); if (i < values.length && values[i] != null) { node.left = new Node(values[i]); q.add(node.left); } i++; if (i < values.length && values[i] != null) { node.right = new Node(values[i]); q.add(node.right); } i++; } return root; }
  static String nextTreeJson(Node root) { ArrayList<String> levels = new ArrayList<>(); ArrayDeque<Node> q = new ArrayDeque<>(); Set<Node> seen = Collections.newSetFromMap(new IdentityHashMap<>()); if (root != null) q.add(root); while (!q.isEmpty()) { int count = q.size(); ArrayList<Node> level = new ArrayList<>(); for (int i = 0; i < count; i++) { Node node = q.remove(); if (!seen.add(node)) throw new HarnessCheck("Returned tree must not reach a node twice."); level.add(node); if (node.left != null) q.add(node.left); if (node.right != null) q.add(node.right); } ArrayList<Integer> row = new ArrayList<>(); for (int i = 0; i < level.size(); i++) { if (level.get(i).next != (i + 1 < level.size() ? level.get(i + 1) : null)) throw new HarnessCheck("next pointers do not match the tree level order."); row.add(level.get(i).val); } levels.add(json(row)); } return "[" + String.join(",", levels) + "]"; }
  static String quadTreeJson(Node root) { ArrayList<String> rows = new ArrayList<>(); quadTreeVisit(root, rows, Collections.newSetFromMap(new IdentityHashMap<>())); return "[" + String.join(",", rows) + "]"; }
  static void quadTreeVisit(Node node, ArrayList<String> rows, Set<Node> ancestors) { if (node == null) return; if (!ancestors.add(node)) throw new HarnessCheck("Returned tree must not contain a cycle."); if (rows.size() >= ${MAX_QUAD_TREE_NODES}) throw new HarnessCheck("Returned quad tree must not expand to more than ${MAX_QUAD_TREE_NODES} nodes."); rows.add("[" + (node.isLeaf ? 1 : 0) + "," + (node.isLeaf ? (node.val == 0 ? 0 : 1) : 1) + "]"); if (!node.isLeaf) { quadTreeVisit(node.topLeft, rows, ancestors); quadTreeVisit(node.topRight, rows, ancestors); quadTreeVisit(node.bottomLeft, rows, ancestors); quadTreeVisit(node.bottomRight, rows, ancestors); } ancestors.remove(node); }
  public static void main(String[] args) {
    ${JAVA_UTF8_STDOUT}
    ArrayList<String> results = new ArrayList<>();
${markedCases(
  spec.cases.map((testCase) => javaCase(spec, testCase)),
  `    System.out.print(${CASE_END_LITERAL});`,
)}
    System.out.print("{\\"results\\":[" + String.join(",", results) + "]}");
  }
}`;
}

function javaClassHarness(spec, candidateCode) {
  candidateCode = candidateCode.replace(
    new RegExp(`\\bpublic(?=\\s+class\\s+${spec.className}\\b)`, "g"),
    "",
  );
  return `import java.util.*;
class ListNode { int val; ListNode next; ListNode() { this(0, null); } ListNode(int val) { this(val, null); } ListNode(int val, ListNode next) { this.val = val; this.next = next; } }
class TreeNode { int val; TreeNode left; TreeNode right; TreeNode() { this(0, null, null); } TreeNode(int val) { this(val, null, null); } TreeNode(int val, TreeNode left, TreeNode right) { this.val = val; this.left = left; this.right = right; } }
${candidateCode}
class Main {
  static String json(String value) { StringBuilder out = new StringBuilder("\\""); for (char c : value.toCharArray()) { if (c == '\\\\' || c == '"') out.append('\\\\').append(c); else if (c < 0x20) out.append(String.format("\\\\u%04x", (int) c)); else out.append(c); } return out.append('"').toString(); }
  static String json(boolean value) { return value ? "true" : "false"; }
  static String json(int value) { return String.valueOf(value); }
  static String json(double value) { return Double.isFinite(value) ? String.valueOf(value) : "null"; }
  static String jsonAny(Object value) { if (value == null) return "null"; if (value instanceof String) return json((String) value); if (value instanceof Integer) return json((Integer) value); if (value instanceof Double) return json((Double) value); if (value instanceof Boolean) return json((Boolean) value); return json(String.valueOf(value)); }
  static TreeNode treeNode(Integer[] values) { if (values.length == 0 || values[0] == null) return null; TreeNode root = new TreeNode(values[0]); ArrayDeque<TreeNode> q = new ArrayDeque<>(); q.add(root); int i = 1; while (!q.isEmpty() && i < values.length) { TreeNode node = q.remove(); if (i < values.length && values[i] != null) { node.left = new TreeNode(values[i]); q.add(node.left); } i++; if (i < values.length && values[i] != null) { node.right = new TreeNode(values[i]); q.add(node.right); } i++; } return root; }
  public static void main(String[] args) {
    ${JAVA_UTF8_STDOUT}
    ArrayList<String> results = new ArrayList<>();
${markedCases(
  spec.cases.map((testCase) => javaClassCase(spec, testCase)),
  `    System.out.print(${CASE_END_LITERAL});`,
)}
    System.out.print("{\\"results\\":[" + String.join(",", results) + "]}");
  }
}`;
}

function javaCase(spec, testCase) {
  const originalRoot = originalTreeRoot(spec);
  const declarations = spec.paramTypes
    .map((type, paramIndex) =>
      javaDeclaration(spec, testCase, type, paramIndex),
    )
    .join("\n");
  const callArgs = callParamNames(spec).join(", ");
  const call = Number.isInteger(spec.outputPrefixParam)
    ? `int outputSize = solution.${spec.entry}(${callArgs});\n      ${javaPrefixGuard(spec, "outputSize")}\n      Object actual = ${javaPrefixExpression(spec, "outputSize")};`
    : spec.returnType === "void"
      ? `solution.${spec.entry}(${callArgs});\n      Object actual = ${javaActualExpression(spec)};`
      : `Object actual = solution.${spec.entry}(${callArgs});`;
  return `    try {
${declarations}
      ${
        spec.originalTreeNodeError
          ? `java.util.ArrayList<TreeNode> originalTreeNodes = new java.util.ArrayList<>();
      if (${originalRoot.name} != null) originalTreeNodes.add(${originalRoot.name});
      for (int i = 0; i < originalTreeNodes.size(); i++) {
        TreeNode node = originalTreeNodes.get(i);
        if (node.left != null) originalTreeNodes.add(node.left);
        if (node.right != null) originalTreeNodes.add(node.right);
      }`
          : ""
      }
      Solution solution = new Solution();
      long start = System.nanoTime();
      ${call}
      double elapsed = (System.nanoTime() - start) / 1000000.0;
      ${
        spec.originalTreeNodeError
          ? `boolean original = false;
      for (int i = 0; i < originalTreeNodes.size(); i++) {
        if (originalTreeNodes.get(i) == actual) { original = true; break; }
      }
      if (actual != null && !original) throw new HarnessCheck(${JSON.stringify(spec.originalTreeNodeError)});`
          : ""
      }
      results.add("{\\"actual\\":" + ${javaJsonExpression(spec, "actual")} + ",\\"timeMs\\":" + json(elapsed) + "}");
    } catch (Throwable error) {
      results.add("{\\"error\\":" + json(error.toString()) + ",\\"timeMs\\":0}");
    }`;
}

function javaClassCase(spec, testCase) {
  const [methods, argsList] = testCase.input;
  return `    try {
      long start = System.nanoTime();
      ${spec.className} instance = new ${spec.className}(${javaClassArgs(argsList[0], spec.constructorArgTypes).join(", ")});
      ArrayList<String> actual = new ArrayList<>();
      actual.add("null");
${methods
  .slice(1)
  .map((method, index) =>
    javaClassMethodCall(
      method,
      argsList[index + 1],
      classReturnType(spec, testCase, method, index + 1),
    ),
  )
  .join("\n")}
      double elapsed = (System.nanoTime() - start) / 1000000.0;
      results.add("{\\"actual\\":[" + String.join(",", actual) + "],\\"timeMs\\":" + json(elapsed) + "}");
    } catch (Throwable error) {
      results.add("{\\"error\\":" + json(error.toString()) + ",\\"timeMs\\":0}");
    }`;
}

function javaClassMethodCall(method, args, returnType) {
  const call = `instance.${method}(${(args || []).map((value) => javaClassLiteral(value)).join(", ")})`;
  return returnType === "void"
    ? `      ${call};\n      actual.add("null");`
    : `      actual.add(jsonAny(${call}));`;
}

function javaClassArgs(args, argTypes) {
  return (args || []).map((value, index) => {
    if (argTypes?.[index] === "binaryTree")
      return treeNodeLiteral(value, "java");
    return javaClassLiteral(value);
  });
}

function javaClassLiteral(value) {
  if (typeof value === "string") return nativeLiteral(value, "string", "java");
  if (typeof value === "boolean")
    return nativeLiteral(value, "boolean", "java");
  if (Number.isInteger(value)) return nativeLiteral(value, "integer", "java");
  if (typeof value === "number") return nativeLiteral(value, "double", "java");
  if (Array.isArray(value)) return nativeLiteral(value, "integer[]", "java");
  if (value === null) return "null";
  throw new Error(`Unsupported Java class literal: ${JSON.stringify(value)}`);
}

function javaActualExpression(spec) {
  if (Number.isInteger(spec.outputParam))
    return spec.paramNames[spec.outputParam];
  return "actual";
}

function javaPrefixExpression(spec, lengthName) {
  if (Number.isInteger(spec.outputPrefixParam)) {
    const name = spec.paramNames[spec.outputPrefixParam];
    return `Arrays.copyOf(${name}, ${lengthName})`;
  }
  return lengthName;
}

function javaPrefixGuard(spec, lengthName) {
  const name = spec.paramNames[spec.outputPrefixParam];
  return `if (${lengthName} < 0 || ${lengthName} > ${name}.length) throw new HarnessCheck("Return value must be an integer length for the kept prefix.");`;
}

function cppJsonExpression(spec, actualName) {
  if (spec.outputType === "randomList")
    return `randomListToJson(${actualName})`;
  if (spec.outputType === "graphNode") return `graphToJson(${actualName})`;
  if (spec.outputType === "nextTree") return `nextTreeToJson(${actualName})`;
  if (spec.outputType === "quadTree") return `quadTreeToJson(${actualName})`;
  return `toJson(${actualName})`;
}

function javaJsonExpression(spec, actualName) {
  if (spec.outputType === "randomList")
    return `randomListJson((Node) ${actualName})`;
  if (spec.outputType === "graphNode") return `graphJson((Node) ${actualName})`;
  if (spec.outputType === "nextTree")
    return `nextTreeJson((Node) ${actualName})`;
  if (spec.outputType === "quadTree")
    return `quadTreeJson((Node) ${actualName})`;
  // `actual` is an Object, and `jsonAny` answers "null" for a null one before
  // it can look at a type, so an empty list or tree never reached the
  // overloads that print it as [], the answer every other language gives.
  // A null carries no type, so the judge's output type has to supply it.
  if (spec.outputType === "linkedList") return `json((ListNode) ${actualName})`;
  if (spec.outputType === "binaryTree") return `json((TreeNode) ${actualName})`;
  return `jsonAny(${actualName})`;
}

function cppDeclaration(spec, testCase, type, index) {
  const name = spec.paramNames[index];
  const argType = spec.argTypes?.[index];
  const value = testCase.input[index];
  if (argType === "cyclePos")
    return `    int ${name} = ${nativeLiteral(value, "integer", "cpp")};`;
  if (argType === "linkedList") {
    const pos = Number.isInteger(spec.cyclePosParam)
      ? nativeLiteral(testCase.input[spec.cyclePosParam], "integer", "cpp")
      : "-1";
    return `    ListNode* ${name} = listNode(${nativeLiteral(value, "integer[]", "cpp")}, ${pos});`;
  }
  if (argType === "randomList")
    return `    Node* ${name} = randomList(${randomListLiteral(value, "cpp")});`;
  if (argType === "graphNode")
    return `    Node* ${name} = graphNode(${nativeLiteral(value, "integer[][]", "cpp")});`;
  if (argType === "binaryTree")
    return `    TreeNode* ${name} = ${treeNodeLiteral(value, "cpp")};`;
  if (argType === "nextTree")
    return `    Node* ${name} = nextTree(vector<optional<int>>{${(value || []).map((item) => (item === null ? "nullopt" : String(item))).join(", ")}});`;
  if (argType === "treeNodeValue") {
    const root = originalTreeRoot(spec).name;
    return `    TreeNode* ${name} = findTreeNode(${root}, ${nativeLiteral(value, "integer", "cpp")});`;
  }
  return `    ${compilerType(type, "cpp")} ${name} = ${nativeLiteral(value, type, "cpp")};`;
}

function javaDeclaration(spec, testCase, type, index) {
  const name = spec.paramNames[index];
  const argType = spec.argTypes?.[index];
  const value = testCase.input[index];
  if (argType === "cyclePos")
    return `      int ${name} = ${nativeLiteral(value, "integer", "java")};`;
  if (argType === "linkedList") {
    const pos = Number.isInteger(spec.cyclePosParam)
      ? nativeLiteral(testCase.input[spec.cyclePosParam], "integer", "java")
      : "-1";
    return `      ListNode ${name} = listNode(${nativeLiteral(value, "integer[]", "java")}, ${pos});`;
  }
  if (argType === "randomList")
    return `      Node ${name} = randomList(${randomListLiteral(value, "java")});`;
  if (argType === "graphNode")
    return `      Node ${name} = graphNode(${nativeLiteral(value, "integer[][]", "java")});`;
  if (argType === "binaryTree")
    return `      TreeNode ${name} = ${treeNodeLiteral(value, "java")};`;
  if (argType === "nextTree")
    return `      Node ${name} = nextTree(new Integer[]{${(value || []).map((item) => (item === null ? "null" : String(item))).join(", ")}});`;
  if (argType === "treeNodeValue") {
    const root = originalTreeRoot(spec).name;
    return `      TreeNode ${name} = findTreeNode(${root}, ${nativeLiteral(value, "integer", "java")});`;
  }
  return `      ${compilerType(type, "java")} ${name} = ${nativeLiteral(value, type, "java")};`;
}

function cDeclaration(spec, testCase, type, index) {
  const name = spec.paramNames[index];
  const argType = spec.argTypes?.[index];
  const value = testCase.input[index];
  if (argType === "cyclePos")
    return `    int ${name} = ${nativeLiteral(value, "integer", "c")};`;
  if (argType === "linkedList") {
    const array = cArrayDeclaration(`${name}Values`, value, "integer");
    const pos = Number.isInteger(spec.cyclePosParam)
      ? nativeLiteral(testCase.input[spec.cyclePosParam], "integer", "c")
      : "-1";
    return `${array}\n    struct ListNode* ${name} = listNodeCycle(${name}Values, ${name}ValuesSize, ${pos});\n    int ${name}Size = ${name}ValuesSize;`;
  }
  if (argType === "linkedListArray")
    return cLinkedListArrayDeclaration(name, value);
  if (argType === "binaryTree")
    return cTreeDeclaration(name, value, "treeNode");
  if (argType === "nextTree")
    return cTreeDeclaration(name, value, "nextTree", "struct Node*");
  if (argType === "treeNodeValue") {
    const root = originalTreeRoot(spec).name;
    const literal = nativeLiteral(value, "integer", "c");
    return `    struct TreeNode* ${name} = findTreeNode(${root}, ${literal});
    if (!${name}) {
      fprintf(harnessOut, "{\\"actual\\":null,\\"error\\":\\"Could not find tree node value %d.\\",\\"timeMs\\":0}", (int)(${literal}));
      break;
    }`;
  }
  if (argType === "randomList") return cRandomListDeclaration(name, value);
  if (argType === "graphNode")
    return `${cMatrixDeclaration(`${name}Adjacency`, value, "integer")}\n    struct Node* ${name} = graphNode(${name}Adjacency, ${name}AdjacencySize, ${name}AdjacencyColSize);`;
  if (type.endsWith("[][]") || /^list<list<.+>>$/.test(type))
    return cMatrixDeclaration(name, value, nestedItemType(type));
  if (type.endsWith("[]") || /^list<.+>$/.test(type))
    return cArrayDeclaration(name, value, nestedItemType(type));
  if (type === "string")
    return `    char ${name}[] = ${nativeLiteral(value, type, "c")};`;
  return `    ${compilerType(type, "c")} ${name} = ${nativeLiteral(value, type, "c")};`;
}

function callParamNames(spec) {
  return spec.paramNames.filter(
    (_, index) => spec.argTypes?.[index] !== "cyclePos",
  );
}

function arrayLiteral(value, itemType, language) {
  const values = value || [];
  if (language === "c")
    return `{${values.map((item) => nativeLiteral(item, itemType, language)).join(", ")}}`;
  if (language === "cpp") {
    if (itemType === "TreeNode")
      return `{${values.map((item) => nativeLiteral(item, itemType, language)).join(", ")}}`;
    if (itemType === "integer" && values.some((item) => item === null))
      return `{${values.map((item) => (item === null ? "nullopt" : String(item))).join(", ")}}`;
    return `{${values.map((item) => nativeLiteral(item, itemType, language)).join(", ")}}`;
  }
  const type = compilerType(`${itemType}[]`, language);
  return `new ${type}${javaArrayBody(values, itemType)}`;
}

function javaArrayBody(values, itemType) {
  return `{${(values || [])
    .map((item) => {
      if (itemType === "integer" && item === null) return "null";
      return nativeLiteral(item, itemType, "java");
    })
    .join(", ")}}`;
}

function listLiteral(value, itemType, language) {
  const values = value || [];
  if (language === "c") return arrayLiteral(values, itemType, language);
  if (language === "cpp")
    return `{${values.map((item) => nativeLiteral(item, itemType, language)).join(", ")}}`;
  return `Arrays.asList(${values.map((item) => nativeLiteral(item, itemType, language)).join(", ")})`;
}

function randomListLiteral(value, language) {
  if (language === "cpp") {
    return `{${(value || []).map(([item, random]) => `{${item}, ${random === null ? "nullopt" : random}}`).join(", ")}}`;
  }
  const rows = (value || []).map(([item, random]) => [item, random ?? -1]);
  return nativeLiteral(rows, "integer[][]", language);
}

function helperCall(name, value, type, language, nullable = false) {
  if (nullable && value === null) return "null";
  return `${name}(${nativeLiteral(value || [], type, language)})`;
}

function treeNodeLiteral(value, language) {
  if (value === null) return "null";
  const values = value || [];
  if (language === "cpp") {
    return `treeNode(vector<optional<int>>{${values.map((item) => (item === null ? "nullopt" : String(item))).join(", ")}})`;
  }
  return `treeNode(new Integer[]{${values.map((item) => (item === null ? "null" : String(item))).join(", ")}})`;
}

/// `-std=c17` keeps trigraphs, which are replaced before a literal is read, so
/// a case typed as "abc??!def" reached C as "abc|def" while C++ and Java saw it
/// as typed. `\?` is C's own escape for a question mark and no trigraph forms
/// across it. JSON also writes a control character as `\u00XX`, which C17
/// refuses as a universal character name below U+00A0, so those become octal
/// escapes instead. Octal stops at three digits, unlike `\x`, so a hex digit
/// typed after one is not read into it. The scan takes each backslash pair
/// whole first, so a typed backslash followed by "u0001" keeps its spelling,
/// and no JSON escape contains `?`.
function cStringLiteral(value) {
  return JSON.stringify(value).replace(
    /\\u00([0-9a-f]{2})|\\.|\?/g,
    (match, hex) => {
      if (hex) return octalEscape(parseInt(hex, 16));
      return match === "?" ? "\\?" : match;
    },
  );
}

/// A raw newline or carriage return between quotes ends a character literal in
/// C, C++ and Java alike, so every character below a space (U+0000 to U+001F)
/// is written as the octal escape all three read the same way.
function charLiteral(value) {
  const escaped = String(value).replace(/['\\]/g, "\\$&");
  const spelled = [...escaped].map((c) =>
    c < " " ? octalEscape(c.charCodeAt(0)) : c,
  );
  return `'${spelled.join("")}'`;
}

function octalEscape(code) {
  return `\\${code.toString(8).padStart(3, "0")}`;
}

function cNeedsSize(type) {
  return (
    type.endsWith("[]") || type.endsWith("[][]") || /^list<.+>$/.test(type)
  );
}

/// A string element gets a `char` array of its own, as a string argument
/// does: a solution may edit an input string where it stands, and an element
/// written as a literal is read-only. The "Item" in the name keeps the first
/// string of `Row1` from being spelled like `Row10`.
function cArrayDeclaration(name, value, itemType) {
  const values = value || [];
  const type = compilerType(itemType, "c");
  let strings = "";
  let literal = values.length ? arrayLiteral(values, itemType, "c") : "{0}";
  if (itemType === "string" && values.length) {
    const names = values.map((_, index) => `${name}Item${index}`);
    strings = values
      .map(
        (item, index) =>
          `    static char ${names[index]}[] = ${nativeLiteral(item, itemType, "c")};\n`,
      )
      .join("");
    literal = `{${names.join(", ")}}`;
  }
  return `${strings}    ${type} ${name}[] = ${literal};\n    int ${name}Size = ${values.length};`;
}

function cMatrixDeclaration(name, value, itemType) {
  const rows = value || [];
  const rowDecls = rows
    .map((row, index) => cArrayDeclaration(`${name}Row${index}`, row, itemType))
    .join("\n");
  const rowNames = rows.map((_, index) => `${name}Row${index}`);
  const rowPointers = rowNames.length ? `{${rowNames.join(", ")}}` : "{NULL}";
  const colSizes = rows.length
    ? `{${rows.map((row) => (row || []).length).join(", ")}}`
    : "{0}";
  const pointerType = compilerType(`${itemType}[]`, "c");
  return `${rowDecls}
    ${pointerType} ${name}[] = ${rowPointers};
    int ${name}Size = ${rows.length};
    int ${name}ColSize[] = ${colSizes};`;
}

function cLinkedListArrayDeclaration(name, value) {
  const lists = value || [];
  const declarations = lists
    .map((items, index) => {
      const array = cArrayDeclaration(
        `${name}Values${index}`,
        items,
        "integer",
      );
      return `${array}\n    struct ListNode* ${name}Node${index} = listNode(${name}Values${index}, ${name}Values${index}Size);`;
    })
    .join("\n");
  const nodeNames = lists.map((_, index) => `${name}Node${index}`);
  const pointers = nodeNames.length ? `{${nodeNames.join(", ")}}` : "{NULL}";
  return `${declarations}${declarations ? "\n" : ""}    struct ListNode* ${name}[] = ${pointers};\n    int ${name}Size = ${lists.length};`;
}

function cTreeDeclaration(name, value, helper, type = "struct TreeNode*") {
  const values = value || [];
  const encoded = values.map((item) => (item === null ? 0 : item));
  const nulls = values.map((item) => (item === null ? "true" : "false"));
  return `    int ${name}Values[] = ${encoded.length ? `{${encoded.join(", ")}}` : "{0}"};
    bool ${name}Nulls[] = ${nulls.length ? `{${nulls.join(", ")}}` : "{true}"};
    int ${name}Size = ${values.length};
    ${type} ${name} = ${helper}(${name}Values, ${name}Nulls, ${name}Size);`;
}

function cRandomListDeclaration(name, value) {
  const rows = (value || []).map(
    ([item, random]) => `{${item}, ${random ?? -1}}`,
  );
  return `    int ${name}Values[][2] = ${rows.length ? `{${rows.join(", ")}}` : "{{0, -1}}"};
    int ${name}Size = ${(value || []).length};
    struct Node* ${name} = randomList(${name}Values, ${name}Size);`;
}

function nestedItemType(type) {
  const list = type.match(/^list<(.+)>$/);
  if (list) return nestedItemType(list[1]);
  while (type.endsWith("[]")) type = type.slice(0, -2);
  return type;
}

function boxedJavaType(type) {
  return (
    { int: "Integer", double: "Double", boolean: "Boolean", char: "Character" }[
      type
    ] || type
  );
}

function compilerText(value) {
  if (Array.isArray(value))
    return stripAnsi(value.map((item) => item.text ?? item).join("\n"));
  return stripAnsi(value);
}
