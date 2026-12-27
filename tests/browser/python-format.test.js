// Run with: node --test tests/browser/python-format.test.js
//
// What the Python formatter answers for a buffer, in Node: the style the
// lobby's indentation asks for, and where a failure is placed. Then, in
// Chromium under Pyodide, that every Python reference keeps its AST and
// formats idempotently. The button and the chord in a real page are in
// format-shortcut.test.js.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { INDENT_UNITS } from "../../web/editor-options.js";
import { createPythonFormatter } from "../../web/format-python.js";
import { filesUnder, PYTHON_MESSY, PYTHON_TIDY, root } from "./source.js";
import { base, browserSuite, it, openPage } from "./suite.js";

// Node's fetch cannot read a file: URL, so the glue is started from the bytes.
async function loadFromDisk(url) {
  const ruff = await import(url.href);
  ruff.initSync({
    module: readFileSync(new URL("./ruff_wasm_bg.wasm", url)),
  });
  return ruff;
}

const FOUR = "    ";
// One formatter per indentation: each builds its workspace on its first call.
const formatFour = createPythonFormatter(loadFromDisk);
const format = (code) => formatFour(code, 0, FOUR);

test("formats under each indentation the lobby offers", async () => {
  const four = await format(PYTHON_MESSY);
  assert.equal(four.ok, true);
  assert.equal(four.value, PYTHON_TIDY);
  const two = await createPythonFormatter(loadFromDisk)(PYTHON_MESSY, 0, "  ");
  assert.equal(
    two.value,
    'def f(a, b):\n  if a:\n    return b\n  return "x"\n',
  );
  const tab = await createPythonFormatter(loadFromDisk)(PYTHON_MESSY, 0, "\t");
  assert.equal(
    tab.value,
    'def f(a, b):\n\tif a:\n\t\treturn b\n\treturn "x"\n',
  );
});

test("the caret goes to the end of the formatted text", async () => {
  const result = await format(PYTHON_MESSY);
  assert.equal(result.cursor, result.value.length);
});

test("a buffer of only whitespace becomes one newline", async () => {
  assert.equal((await format("   \n\n")).value, "\n");
  assert.equal((await format("")).value, "");
});

test("a failure is placed by line and column, counted from one", async () => {
  assert.deepEqual(await format("def f(:\n  pass\n"), {
    ok: false,
    message:
      "Expected a parameter or the end of the parameter list at line 1, column 7",
  });
  // Ruff counts bytes: the e-acute is two of them. The place counts UTF-16
  // units, where the e-acute is one and a character outside the BMP two.
  const accented = await format("x = '\u00e9'\ndef f(:\n  pass\n");
  assert.match(accented.message, / at line 2, column 7$/);
  // Code points would give 10 here and bytes 13.
  assert.deepEqual(await format("x = '\u{1F600}' +\n"), {
    ok: false,
    message: "Expected an expression at line 1, column 11",
  });
  const crlf = await format("\u00e9 = 1\r\ndef f(:\r\n");
  assert.match(crlf.message, / at line 2, column 7$/);
  // A leading byte order mark is a character of the buffer and three of
  // Ruff's bytes, so it moves a first-line place by one column.
  const bom = await format("\ufeffdef f(:\n  pass\n");
  assert.match(bom.message, / at line 1, column 8$/);
});

test("a formatter that cannot load answers, and the next call retries", async () => {
  let calls = 0;
  const flaky = createPythonFormatter(async (url) => {
    calls += 1;
    if (calls === 1) throw new Error("offline");
    assert.equal(url.search, "?retry=1");
    return loadFromDisk(url);
  });
  assert.deepEqual(await flaky("x = 1\n", 0, FOUR), {
    ok: false,
    message: "The formatter could not be loaded",
  });
  assert.equal((await flaky("x  =  1\n", 0, FOUR)).value, "x = 1\n");
  assert.equal(calls, 2);
});

browserSuite();

it("preserves AST and is idempotent for every Python reference, as committed and as ast.unparse writes it, under Pyodide", async (t) => {
  const page = await openPage(t);
  await page.goto(`${base}/vendor/ruff-wasm/README.md`);
  await page.addScriptTag({ url: `${base}/vendor/pyodide/pyodide.js` });
  const files = filesUnder("problem-bank/references", ".py").sort();
  const inputs = files.map((name) => ({
    path: `problem-bank/references/${name}`,
    source: readFileSync(join(root, "problem-bank/references", name), "utf8"),
  }));
  const run = { entries: inputs, indents: Object.entries(INDENT_UNITS) };
  const result = await page.evaluate(async ({ entries, indents }) => {
    const pyodide = await globalThis.loadPyodide({
      indexURL: "/vendor/pyodide/",
    });
    pyodide.runPython("import ast, sys");
    const version = pyodide.runPython("sys.version.split()[0]");
    // The module the editor imports, so the settings checked are the ones
    // that ship, under each indentation the lobby offers (INDENT_UNITS), one
    // formatter for each since a formatter keeps its first call's indent.
    const { createPythonFormatter } = await import("/format-python.js");
    const formats = new Map(
      indents.map(([, indent]) => [indent, createPythonFormatter()]),
    );
    const baselineErrors = [];
    const formattingErrors = [];
    const astMismatches = [];
    const notIdempotent = [];
    // Per input and indentation: how many files the formatter changed, so
    // the AST and idempotence counts say how many of them tested it.
    const changed = {};
    let parseable = 0;
    for (const entry of entries) {
      pyodide.globals.set("source", entry.source);
      let before;
      let unparsed;
      try {
        before = pyodide.runPython("ast.dump(ast.parse(source))");
        // unparse ends without the newline Ruff writes, which alone would
        // count as a change.
        unparsed = `${pyodide.runPython("ast.unparse(ast.parse(source))")}\n`;
      } catch (error) {
        baselineErrors.push({ path: entry.path, error: String(error) });
        continue;
      }
      parseable += 1;
      // The references are mostly in the style Ruff writes already, so the
      // committed text alone leaves it little to do. The same program as
      // ast.unparse lays it out, with its own breaks and quotes, gives it
      // more; the committed text stays for its comments, which unparse
      // drops.
      const inputs = { committed: entry.source, unparsed };
      for (const [input, code] of Object.entries(inputs)) {
        for (const [name, indent] of indents) {
          const key = `${input} ${name}`;
          changed[key] ??= 0;
          const where = `${entry.path} (${key})`;
          const formatted = await formats.get(indent)(code, 0, indent);
          if (!formatted.ok) {
            formattingErrors.push({ path: where, error: formatted.message });
            continue;
          }
          if (formatted.value !== code) changed[key] += 1;
          pyodide.globals.set("formatted", formatted.value);
          try {
            if (before !== pyodide.runPython("ast.dump(ast.parse(formatted))"))
              astMismatches.push(where);
          } catch (error) {
            formattingErrors.push({ path: where, error: String(error) });
            continue;
          }
          const again = await formats.get(indent)(formatted.value, 0, indent);
          if (!again.ok || again.value !== formatted.value)
            notIdempotent.push(where);
        }
      }
    }
    return {
      version,
      files: entries.length,
      parseable,
      changed,
      baselineErrors,
      formattingErrors,
      astMismatches,
      notIdempotent,
    };
  }, run);
  // One line per input and indentation: each is a run over every file.
  for (const [key, count] of Object.entries(result.changed)) {
    const failed = (list) => list.filter((where) => where.endsWith(`(${key})`));
    const errors = failed(result.formattingErrors.map(({ path }) => path));
    const kept = result.parseable - errors.length;
    console.log(
      `Pyodide CPython ${result.version}, ${key}: changed ${count}/${result.parseable}; AST kept ${kept - failed(result.astMismatches).length}/${result.parseable}; idempotent ${kept - failed(result.notIdempotent).length}/${result.parseable}`,
    );
  }
  console.log(
    `${result.parseable}/${result.files} references parse; formatter errors ${JSON.stringify(result.formattingErrors)}; baseline parse errors ${JSON.stringify(result.baselineErrors)}`,
  );
  // Which references exist is pinned by tests/test_gen_problems.py; here an
  // empty folder must not pass for a clean run.
  assert.ok(result.files > 0);
  assert.deepEqual(result.baselineErrors, []);
  assert.deepEqual(result.formattingErrors, []);
  assert.deepEqual(result.astMismatches, []);
  assert.deepEqual(result.notIdempotent, []);
  assert.equal(result.parseable, result.files);
  // A formatter that returned its input would pass every check above, so
  // the unparsed text has to change. unparse indents by four, so under two
  // spaces or a tab every file is rewritten; under four, some files come
  // out of unparse already in Ruff's style.
  for (const name of Object.keys(INDENT_UNITS)) {
    const count = result.changed[`unparsed ${name}`];
    if (INDENT_UNITS[name] === FOUR) assert.ok(count > 0, name);
    else assert.equal(count, result.parseable, name);
  }
});
