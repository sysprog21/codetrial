import { before, describe, it, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { generateHarness } from "../../web/compiler-explorer.js";
import { createSyntaxParser } from "../../web/syntax-parser.js";
import { webFile, pageMap, judges } from "./compiler-explorer-fixture.js";

const cppSyntax = createSyntaxParser({
  loadBytes: async (url) => new Uint8Array(readFileSync(url)),
  now: () => 0,
});

// The C starters describe struct Node in a comment, and the harness declares
// the struct the code is compiled against. Nothing ties the two copies
// together, so a field named in one and not the other only shows up as a
// compile error for a candidate who wrote what the comment said, as the
// graph clone starter's numNeighbors once did against a harness that
// named the field neighborsSize.
test("every struct Node field a C starter documents is one the harness declares", () => {
  const fieldsOf = (body) =>
    body
      .split(";")
      .map((declaration) => declaration.trim())
      .filter(Boolean)
      .map((declaration) => {
        const name = declaration.match(/^\w+(?:\s+\w+)?[\s*]+(\w+)$/)?.[1];
        assert.ok(
          name,
          `cannot read a struct Node field from "${declaration}"`,
        );
        return name;
      });
  const harness = generateHarness("c", judges["clone-graph"], "").match(
    /struct\s+Node\s*\{([^}]*)\}/,
  );
  assert.ok(harness, "the C harness no longer declares struct Node");
  const declared = new Set(fieldsOf(harness[1]));

  for (const [id, { page }] of Object.entries(pageMap)) {
    const starter = JSON.parse(
      readFileSync(webFile(`problems/${page}.json`), "utf8"),
    ).starterCode.c;
    const usesNode = [
      ...(judges[id].paramTypes ?? []),
      judges[id].returnType,
    ].includes("Node");
    if (!usesNode) continue;
    // Drop the comment's leading asterisks first, so a brace on its own line
    // still reads as part of the struct.
    const comment = starter
      ?.replace(/^\s*\*/gm, "")
      .match(/struct\s+Node\s*\{([^}]*)\}/);
    assert.ok(comment, `${page}: the C starter does not document struct Node`);
    for (const field of fieldsOf(comment[1])) {
      assert.ok(
        declared.has(field),
        `${page}: the C starter documents struct Node field ${field}, which the harness does not declare`,
      );
    }
  }
});

// The C++ counterpart of the test above: starters describe ListNode, TreeNode
// and Node in a comment, and the harness declares what the code compiles
// against. A constructor drifts too: three tree starters once documented
// `TreeNode(int x) : val(x), left(nullptr) {}`, leaving `right` indeterminate.
const cppNodeClasses = ["ListNode", "TreeNode", "Node"];

function closingIndex(text, open) {
  const [left, right] = text[open] === "(" ? ["(", ")"] : ["{", "}"];
  let depth = 0;
  for (let index = open; index < text.length; index += 1) {
    if (text[index] === left) depth += 1;
    else if (text[index] === right && --depth === 0) return index;
  }
  return -1;
}

// The pieces of `text` between top-level separators, untrimmed, so a caller
// can tell where the first one ends.
function splitTopLevel(text, separator, opens = "({[", closes = ")}]") {
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < text.length; index += 1) {
    if (opens.includes(text[index])) depth += 1;
    else if (closes.includes(text[index])) depth -= 1;
    else if (text[index] === separator && depth === 0) {
      parts.push(text.slice(start, index));
      start = index + 1;
    }
  }
  return [...parts, text.slice(start)];
}

// Parse the extracted class: the starter may document it inside a comment.
// Only list boundaries and defaults come from syntax, not member-set policy.
// Syntax does not resolve names or overloads; targets are checked by arity.
function cppConstructorLists(body, name, where, parse = cppSyntax.parseSyntax) {
  const prefix = `struct ${name} {`;
  const source = prefix + body + "};";
  const tree = parse(source, "cpp");
  assert.ok(
    tree,
    `${where}: C++ parser unavailable or exceeded its parse budget for ${name}`,
  );
  try {
    assert.ok(
      !tree.rootNode.hasError,
      `${where}: invalid or incomplete C++ constructor syntax for ${name}`,
    );
    const lists = new Map();
    const classBody = tree.rootNode.namedChildren[0].childForFieldName("body");
    for (const definition of classBody.namedChildren) {
      if (definition.type !== "function_definition") continue;
      const declarator = definition.childForFieldName("declarator");
      if (declarator?.childForFieldName("declarator")?.text !== name) continue;
      const node = declarator.childForFieldName("parameters");
      assert.ok(
        !node.children.some((child) => child.type === "..."),
        `${where}: unsupported C++ parameter syntax for ${name}`,
      );
      const parameters = node.namedChildren.filter(
        (param) => param.type !== "comment",
      );
      const params = (
        parameters.length === 1 && parameters[0].text === "void"
          ? []
          : parameters
      ).map((param) => {
        assert.ok(
          ["parameter_declaration", "optional_parameter_declaration"].includes(
            param.type,
          ) && param.text !== "void",
          `${where}: unsupported C++ parameter syntax for ${name}`,
        );
        const equal = param.children.find((child) => child.type === "=");
        return {
          ...cppDeclaration(
            source.slice(param.startIndex, equal?.startIndex ?? param.endIndex),
          ),
          optional: param.childForFieldName("default_value") !== null,
        };
      });
      lists.set(node.startIndex - prefix.length, {
        end: node.endIndex - prefix.length - 1,
        params,
      });
      const initializers = definition.namedChildren.find(
        (child) => child.type === "field_initializer_list",
      );
      const entries = (initializers?.namedChildren ?? []).filter(
        (child) => child.type === "field_initializer",
      );
      for (const initializer of entries) {
        if (initializer.namedChildren[0]?.text !== name) continue;
        assert.ok(
          entries.length === 1,
          `${where}: ${name}(${params.map((param) => param.type).join(", ")}) delegates alongside other initializers`,
        );
        const args = initializer.namedChildren.find((child) =>
          ["argument_list", "initializer_list"].includes(child.type),
        );
        assert.ok(args, `${where}: incomplete C++ initializer for ${name}`);
        lists.set(args.startIndex - prefix.length, {
          end: args.endIndex - prefix.length - 1,
          arity: args.namedChildren.filter((child) => child.type !== "comment")
            .length,
        });
      }
    }
    return lists;
  } finally {
    tree.delete();
  }
}

// A declaration's type and name. The last word is the name only when a type
// precedes it, so `TreeNode(int)` has an unnamed int. Spaces stay only between
// words: `TreeNode *left` reads as `TreeNode*`, `unsigned int` keeps its space.
const cppBuiltins = new Set([
  "bool",
  "char",
  "double",
  "float",
  "int",
  "long",
  "short",
  "signed",
  "unsigned",
]);

function cppDeclaration(text) {
  const tokens = text.match(/\w+|[^\w\s]/g) ?? [];
  const last = tokens.at(-1);
  const named =
    tokens.length > 1 && /^\w+$/.test(last) && !cppBuiltins.has(last);
  const type = (named ? tokens.slice(0, -1) : tokens).reduce(
    (out, token) =>
      out + (/\w$/.test(out) && /^\w/.test(token) ? " " : "") + token,
    "",
  );
  return { type, name: named ? last : null };
}

// The members and constructors of class `name` as `source` declares it, or
// null when it does not. A constructor records the parameter types it takes,
// how many of them have defaults, and the members it sets: each top-level
// initializer, and each body statement that assigns a member rather than a
// local. One whose only initializer is another constructor counts as setting
// every member, since that constructor is checked on its own.
function cppClass(source, name, where) {
  const text = source.replace(/\/\/[^\n]*/g, " ");
  const head = text.match(new RegExp(`\\b(?:struct|class)\\s+${name}\\s*\\{`));
  if (!head) return null;
  const open = head.index + head[0].length - 1;
  const close = closingIndex(text, open);
  assert.ok(close > open, `${where}: ${name} has no closing brace`);
  const body = text
    .slice(open + 1, close)
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/\b(?:public|private|protected)\s*:/g, " ");
  const shape = `${where}: only \`${name}(params) : member(value), ... { member = value; }\` constructors and \`type member;\` members of ${name} can be read`;
  const lists = cppConstructorLists(body, name, where);

  const fields = new Map();
  const defaulted = new Set();
  const constructors = [];
  const constructor = new RegExp(`^${name}\\s*\\(`);
  let at = 0;
  const skip = () => {
    while (/\s/.test(body[at] ?? "")) at += 1;
  };
  for (skip(); at < body.length; skip()) {
    const found = body.slice(at).match(constructor);
    if (!found) {
      const [declaration] = splitTopLevel(body.slice(at), ";");
      assert.ok(at + declaration.length < body.length, shape);
      at += declaration.length + 1;
      // A stray `;`, as after `TreeNode() {};`, declares nothing.
      if (!declaration.trim()) continue;
      const bare = declaration.replace(/\s*(?:=[\s\S]*|\{[\s\S]*\})$/, "");
      const { type, name: field } = cppDeclaration(bare);
      assert.ok(field && type, `${shape}, not "${declaration.trim()}"`);
      fields.set(field, type);
      if (bare !== declaration) defaulted.add(field);
      continue;
    }
    const paramsOpen = at + found[0].length - 1;
    const signature = lists.get(paramsOpen);
    assert.ok(signature?.params, shape);
    const params = signature.params;
    at = signature.end + 1;
    skip();
    const initialized = [];
    let delegationArity = null;
    if (body[at] === ":") {
      do {
        at += 1;
        skip();
        const member = body.slice(at).match(/^\w+/)?.[0] ?? "";
        at += member.length;
        skip();
        let argsClose = -1;
        if (member === name) {
          const args = lists.get(at);
          assert.ok(args && args.arity !== undefined, shape);
          argsClose = args.end;
          delegationArity = args.arity;
        } else if ("({".includes(body[at])) argsClose = closingIndex(body, at);
        assert.ok(member && argsClose > 0, shape);
        initialized.push(member);
        at = argsClose + 1;
        skip();
      } while (body[at] === ",");
    }
    const bodyClose = body[at] === "{" ? closingIndex(body, at) : -1;
    assert.ok(bodyClose > 0, shape);
    const assigned = new Set();
    // A parameter shadows a member of its name, so `right = right` sets
    // nothing; only `this->right` reaches the member.
    const locals = new Set(params.map((param) => param.name).filter(Boolean));
    for (const statement of splitTopLevel(body.slice(at + 1, bodyClose), ";")) {
      // `left = right = nullptr` assigns every name before the last `=`; a
      // statement with none, such as `TreeNode *left;`, only declares.
      const parts = statement.split(/(?<![=!<>])=(?!=)/);
      const targets = parts.length > 1 ? parts.slice(0, -1) : [];
      if (!targets.length) {
        const local = cppDeclaration(statement).name;
        if (local) locals.add(local);
      }
      for (const target of targets.map((part) => part.trim())) {
        const member = target.match(/^this\s*->\s*(\w+)$/)?.[1];
        if (member) assigned.add(member);
        else if (/^\w+$/.test(target)) {
          if (!locals.has(target)) assigned.add(target);
        } else {
          const local = cppDeclaration(target).name;
          if (local) locals.add(local);
        }
      }
    }
    at = bodyClose + 1;
    const delegates = initialized.length === 1 && initialized[0] === name;
    constructors.push({
      types: params.map((param) => param.type),
      required: params.filter((param) => !param.optional).length,
      delegationArity: delegates ? delegationArity : null,
      sets: (field) =>
        delegates || initialized.includes(field) || assigned.has(field),
    });
  }
  // Targets can appear after their delegates, so check the complete list.
  // Arity cannot identify the actual overload: TreeNode(int) may delegate to
  // itself even when a double overload accepts the same argument count.
  // Full C++ overload resolution is outside this checker.
  const accepts = (target, arity) =>
    arity >= target.required && arity <= target.types.length;
  // Detect cycles only along chains with a single arity-compatible target
  // at every step; ambiguous targets keep the existing initialization credit.
  for (const start of constructors) {
    const seen = new Set();
    for (let at = start; at.delegationArity !== null;) {
      seen.add(at);
      const targets = constructors.filter(
        (target) => target !== at && accepts(target, at.delegationArity),
      );
      assert.ok(
        targets.length,
        `${where}: ${name}(${at.types.join(", ")}) delegates with ${at.delegationArity} arguments, which no other constructor accepts`,
      );
      if (targets.length > 1) break;
      [at] = targets;
      assert.ok(
        !seen.has(at),
        `${where}: ${name}(${start.types.join(", ")}) delegates in a cycle`,
      );
    }
  }
  return { fields, defaulted, constructors };
}

// What every constructor has to do, in the harness and in a comment alike:
// start each pointer member somewhere, which the harness does, so a comment
// that leaves one out describes code the candidate is not compiled against.
function assertPointersSet(where, name, { fields, defaulted, constructors }) {
  const pointers = [...fields]
    .filter(([field, type]) => type.endsWith("*") && !defaulted.has(field))
    .map(([field]) => field);
  assert.ok(
    constructors.length || !pointers.length,
    `${where}: ${name} declares no constructor, so ${pointers.join(", ")} start indeterminate`,
  );
  for (const { types, sets } of constructors) {
    for (const pointer of pointers) {
      assert.ok(
        sets(pointer),
        `${where}: ${name}(${types.join(", ")}) leaves ${name}::${pointer} uninitialized`,
      );
    }
  }
}

// A documented member has the harness's type, and every call a documented
// constructor accepts, from its required parameters up to all of them,
// compiles against some harness constructor.
function assertDocumentedAsDeclared(where, name, documented, declared) {
  for (const [field, type] of documented.fields) {
    assert.equal(
      declared.fields.get(field),
      type,
      `${where}: the C++ starter documents ${name}::${field} as ${type}, which the harness does not declare`,
    );
  }
  for (const { types, required } of documented.constructors) {
    for (let arity = required; arity <= types.length; arity += 1) {
      const call = types.slice(0, arity);
      assert.ok(
        declared.constructors.some(
          (candidate) =>
            arity >= candidate.required &&
            arity <= candidate.types.length &&
            call.every((type, index) => candidate.types[index] === type),
        ),
        `${where}: the C++ starter documents ${name}(${call.join(", ")}), which no harness constructor accepts`,
      );
    }
  }
  assertPointersSet(where, name, documented);
}

test("the C++ node class reader catches the drift it compares", async () => {
  await cppSyntax.prepareLanguage("cpp");
  const tree = (constructors) =>
    cppClass(
      `struct TreeNode { int val; TreeNode *left; TreeNode *right; ${constructors} };`,
      "TreeNode",
      "inline",
    );
  const check = (constructors) => () =>
    assertPointersSet("inline", "TreeNode", tree(constructors));
  const unset = /TreeNode::right uninitialized/;
  assert.throws(check("TreeNode(int x) : val(x), left(nullptr) {}"), unset);
  assert.throws(
    check("TreeNode(int x) : val(x), left(new TreeNode(0)) {}"),
    unset,
  );
  assert.throws(
    check("TreeNode(int x) { left = nullptr; TreeNode *right = nullptr; }"),
    unset,
  );
  assert.doesNotThrow(
    check("TreeNode(int x) : val(x) { left = right = nullptr; }"),
  );
  assert.doesNotThrow(
    check("TreeNode() : val(0) { this->left = this->right = nullptr; }"),
  );
  assert.throws(
    check("TreeNode(int x) : val(x) { left; right; }"),
    /TreeNode::left/,
  );
  assert.throws(
    check("TreeNode() : val(0) { TreeNode *left; left = right = nullptr; }"),
    /TreeNode::left uninitialized/,
  );
  assert.throws(check(""), /TreeNode declares no constructor, so left, right/);
  assert.throws(
    check(
      "TreeNode(TreeNode *left, TreeNode *right) { left = left; right = right; }",
    ),
    /TreeNode::left uninitialized/,
  );
  assert.doesNotThrow(
    check(
      "TreeNode() : val(0), left(nullptr) { this->right = nullptr; } TreeNode(int x) : TreeNode() {}",
    ),
  );

  const braced = cppClass(
    `struct TreeNode {
      unsigned int val; // the key
      TreeNode *left{nullptr};
      TreeNode *right;
      TreeNode(unsigned int, TreeNode *) : val{0}, right{nullptr} {};
    };`,
    "TreeNode",
    "inline",
  );
  assert.deepEqual(Object.fromEntries(braced.fields), {
    val: "unsigned int",
    left: "TreeNode*",
    right: "TreeNode*",
  });
  assert.deepEqual(braced.constructors[0].types, ["unsigned int", "TreeNode*"]);
  assertPointersSet("inline", "TreeNode", braced);

  const list = (constructor) =>
    cppClass(
      `struct ListNode { int val; ListNode *next; ${constructor} };`,
      "ListNode",
      "inline",
    );
  assert.throws(
    () =>
      assertDocumentedAsDeclared(
        "inline",
        "ListNode",
        list("ListNode(int x = 0, ListNode *n = nullptr) : val(x), next(n) {}"),
        list("ListNode(int x, ListNode *n) : val(x), next(n) {}"),
      ),
    /documents ListNode\(\), which no harness/,
  );
});

describe("C++ delegation target validation", () => {
  before(() => cppSyntax.prepareLanguage("cpp"));
  const direct = "TreeNode() : val(0), left(nullptr), right(nullptr) {}";
  const pair =
    "TreeNode(int x, int y) : val(x), left(nullptr), right(nullptr) {}";
  const defaults =
    "TreeNode(int x, TreeNode *l = nullptr, TreeNode *r = nullptr) : val(x), left(l), right(r) {}";
  const source = (constructors) =>
    `struct TreeNode { int val; TreeNode *left; TreeNode *right; ${constructors} };`;
  const read = (text) => cppClass(text, "TreeNode", "inline");
  const check = (constructors) =>
    assertPointersSet("inline", "TreeNode", read(source(constructors)));

  it("accepts a void parameter list as a zero-argument target", () => {
    assert.doesNotThrow(() =>
      check(
        "TreeNode(int x) : TreeNode() {} TreeNode(void) : val(0), left(nullptr), right(nullptr) {}",
      ),
    );
  });

  for (const [params, args] of [
    ["void, int x", "1"],
    ["void, void", ""],
    ["int x, void", "1"],
  ]) {
    it(`rejects mixed void parameters: ${params}`, () => {
      assert.throws(
        () =>
          check(
            `TreeNode() : TreeNode(${args}) {} TreeNode(${params}) : val(0), left(nullptr), right(nullptr) {}`,
          ),
        { message: "inline: unsupported C++ parameter syntax for TreeNode" },
      );
    });
  }

  for (const [params, required, total] of [
    ["/* before */ void /* after */", 0, 0],
    ["void *p", 1, 1],
    ["void (*callback)(void)", 1, 1],
    ["int x, int y", 2, 2],
    ["int x, int y = 2", 1, 2],
  ]) {
    it(`preserves parameter arity: ${params}`, () => {
      const declared = read(
        source(
          `TreeNode(${params}) : val(0), left(nullptr), right(nullptr) {}`,
        ),
      );
      assertPointersSet("inline", "TreeNode", declared);
      assert.equal(declared.constructors.length, 1);
      assert.equal(declared.constructors[0].required, required);
      assert.equal(declared.constructors[0].types.length, total);
    });
  }

  it("rejects unsupported variadic constructor parameters", () => {
    assert.throws(
      () =>
        check(
          "TreeNode(int x, ...) : val(x), left(nullptr), right(nullptr) {}",
        ),
      { message: "inline: unsupported C++ parameter syntax for TreeNode" },
    );
  });

  it("rejects a delegation cycle", () => {
    assert.throws(
      () =>
        check("TreeNode() : TreeNode(1) {} TreeNode(int x) : TreeNode() {}"),
      {
        message: "inline: TreeNode() delegates in a cycle",
      },
    );
  });

  for (const [label, constructors] of [
    [
      "a chain entering a cycle",
      "TreeNode() : TreeNode(1) {} TreeNode(int x) : TreeNode(1, 2) {} TreeNode(int x, int y) : TreeNode(1) {}",
    ],
    [
      "a cycle through a defaulted target",
      "TreeNode() : TreeNode(1) {} TreeNode(int x, int y = 2) : TreeNode() {}",
    ],
  ]) {
    it(`rejects ${label}`, () => {
      assert.throws(() => check(constructors), {
        message: "inline: TreeNode() delegates in a cycle",
      });
    });
  }

  for (const [label, target, initializers] of [
    [
      "delegation first with a missing target",
      "TreeNode(int x) : val(x), left(nullptr), right(nullptr) {}",
      "TreeNode(), left(nullptr), right(nullptr)",
    ],
    [
      "delegation in the middle with an existing target",
      direct,
      "left(nullptr), TreeNode(), right(nullptr)",
    ],
  ]) {
    it(`rejects mixed initializers: ${label}`, () => {
      assert.throws(
        () => check(`${target} TreeNode(int x, int y) : ${initializers} {}`),
        {
          message:
            "inline: TreeNode(int, int) delegates alongside other initializers",
        },
      );
    });
  }

  for (const [label, constructors, signature, arity] of [
    ["missing target", "TreeNode(int x) : TreeNode() {}", "int", 0],
    ["self-only target", "TreeNode(int x) : TreeNode(1) {}", "int", 1],
    ["too few arguments", `TreeNode() : TreeNode(1) {} ${pair}`, "", 1],
    [
      "too many arguments",
      `${direct} TreeNode(int x) : TreeNode(1, 2) {}`,
      "int",
      2,
    ],
    [
      "template comma is not two arguments",
      "TreeNode() : TreeNode(std::pair<int, int>{}) {} TreeNode(int x, int y) : val(x), left(nullptr), right(nullptr) {}",
      "",
      1,
    ],
    [
      "later invalid delegate",
      `${direct} TreeNode(int x) : TreeNode() {} TreeNode(int x, int y) : TreeNode(1, 2, 3) {}`,
      "int, int",
      3,
    ],
  ]) {
    it(`rejects ${label}`, () => {
      assert.throws(() => check(constructors), {
        message: `inline: TreeNode(${signature}) delegates with ${arity} arguments, which no other constructor accepts`,
      });
    });
  }

  for (const [label, constructors] of [
    ["later target", `TreeNode(int x) : TreeNode() {} ${direct}`],
    [
      "multiple valid delegates",
      `${direct} TreeNode(int x) : TreeNode() {} TreeNode(int x, int y) : TreeNode(1) {}`,
    ],
    [
      "a chain through a unique defaulted intermediate target",
      "TreeNode() : TreeNode(1, nullptr) {} TreeNode(int x, TreeNode *l, TreeNode *r = nullptr) : TreeNode(1) {} TreeNode(int x) : val(x), left(nullptr), right(nullptr) {}",
    ],
    [
      "ambiguous target sets without selecting overloads",
      "TreeNode() : TreeNode(1) {} TreeNode(int x) : TreeNode() {} TreeNode(double x) : TreeNode(1) {}",
    ],
    [
      "template-id argument",
      "TreeNode() : TreeNode(std::pair<int, int>{}) {} TreeNode(std::pair<int, int> x) : val(0), left(nullptr), right(nullptr) {}",
    ],
    [
      "member initializer containing a constructor call",
      `${direct} TreeNode(int x) : val(x), left(new TreeNode()), right(nullptr) {}`,
    ],
    ...["1", "1, nullptr", "1, nullptr, nullptr"].map((args) => [
      `default arity ${args.split(",").length}`,
      `TreeNode() : TreeNode(${args}) {} ${defaults}`,
    ]),
    [
      "ungrouped default comparison",
      "TreeNode(int x, TreeNode *l, TreeNode *r) : TreeNode(1, nullptr) {} TreeNode(int x = 1 < 2, TreeNode *l = nullptr) : val(x), left(l), right(nullptr) {}",
    ],
  ]) {
    it(`accepts ${label}`, () =>
      assert.doesNotThrow(() => check(constructors)));
  }

  it("checks pointer initialization at delegation targets", () => {
    assert.throws(
      () =>
        check(
          "TreeNode(int x) : TreeNode() {} TreeNode() : val(0), left(nullptr) {}",
        ),
      { message: "inline: TreeNode() leaves TreeNode::right uninitialized" },
    );
  });
});

test("every C++ starter documents ListNode, TreeNode and Node as the harness declares them", async () => {
  await cppSyntax.prepareLanguage("cpp");
  const harnessSource = generateHarness(
    "cpp",
    judges["clone-graph"],
    "class Solution {};",
  );
  const harness = Object.fromEntries(
    cppNodeClasses.map((name) => {
      const declared = cppClass(harnessSource, name, "the C++ harness");
      assert.ok(declared, `the C++ harness no longer declares ${name}`);
      assertPointersSet("the C++ harness", name, declared);
      return [name, declared];
    }),
  );

  let documented = 0;
  for (const [id, { page }] of Object.entries(pageMap)) {
    const starter =
      JSON.parse(readFileSync(webFile(`problems/${page}.json`), "utf8"))
        .starterCode.cpp ?? "";
    // Drop the comment's leading asterisks, as the C test does.
    const comment = starter.replace(/^\s*\*(?!\/)/gm, "");
    // What the judge passes or returns; `ListNode[]` counts as ListNode, and a
    // class judge's `binaryTree` constructor argument as TreeNode.
    const used = new Set(
      [
        ...(judges[id].paramTypes ?? []),
        judges[id].returnType,
        ...(judges[id].constructorArgTypes ?? []),
      ].map((type) =>
        type === "binaryTree" ? "TreeNode" : type?.replace(/\[\]$/, ""),
      ),
    );
    for (const name of cppNodeClasses) {
      const starterClass = cppClass(comment, name, page);
      if (!starterClass) {
        assert.ok(
          !used.has(name),
          `${page}: the C++ judge uses ${name}, which the starter does not document`,
        );
        continue;
      }
      documented += 1;
      assertDocumentedAsDeclared(page, name, starterClass, harness[name]);
    }
  }
  assert.ok(documented > 0, "no C++ starter documents a node class");
});
