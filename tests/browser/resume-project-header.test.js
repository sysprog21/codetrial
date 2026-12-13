import assert from "node:assert/strict";
import { test } from "node:test";
import { projectHeader } from "../../web/resume-document.js";

const run = (text, x, right, y = 690) => ({ text, x, right, y, size: 10 });
const context = {
  entry: { title: "Alpha Service", items: [] },
  entryX: 40,
  dateColumns: [{ x: 430, right: 560 }],
};

test("a split header returns its full title and date column without changing context", () => {
  const lines = [
    run("Beta", 40, 75),
    run("Service", 110, 180),
    run("Spring", 480, 520),
    run("2026", 540, 560),
    run("- Reduced latency to 15 ms.", 40, 300, 672),
  ];
  const before = structuredClone(context);
  assert.deepEqual(projectHeader(lines, 0, 4, context), {
    title: "Beta Service Spring 2026",
    rowRange: "",
    labelAt: 2,
    column: { x: 480, right: 560 },
    opens: true,
  });
  assert.equal(
    projectHeader(lines, 0, 4, { ...context, continues: true }).opens,
    false,
  );
  assert.deepEqual(context, before);
});

test("a complete detail returns its original row without opening a project", () => {
  const lines = [
    run("Reduced latency by 40%. Source", 40, 220),
    run("2026", 430, 560),
    run("- Added a cache.", 40, 220, 672),
  ];
  const header = projectHeader(lines, 0, 2, context);
  assert.equal(header.title, "Reduced latency by 40%. Source 2026");
  assert.equal(header.labelAt, 1);
  assert.equal(header.opens, false);
});
