import { test } from "node:test";
import assert from "node:assert/strict";
import { decomposeResume } from "../../web/resume-document.js";
import { achievementNumbers, assessResume } from "../../web/resume-doctor.js";
import { hasPortrait } from "../../web/resume-photo.js";

const sample = `Alex Sample
alex@example.invalid

Summary
My focus is observability and storage.

Education
BSc in Computing | Example University

Awards
- Received the Department Project Award.

Work Experience
Intern | Example Systems | Jan 2025 - Jun 2025
- Reduced p95 latency from 18 ms to 9 ms.
Intern | Example Observatory | Jun 2024 - Aug 2024
- Improved indexing throughput by 80%.

Projects
Open Telemetry Adapter | Community project
- Cut lookup time by 40% across 3 projects.

Publications
- Published an analysis of cache behavior.

Technical Skills
Rust, MySQL, GitHub`;
const today = new Date("2026-07-01");
const report = (value = sample, options = {}) =>
  assessResume(decomposeResume(value), { today, ...options });
const reasons = ({ findings }) => findings.map(({ reason }) => reason).sort();

test("a strong new-graduate resume has zero local errors and a fixed suggestion list", () => {
  const result = report();
  assert.equal(result.group, "early");
  assert.equal(result.assessOrder, true);
  assert.deepEqual(result.findings, [
    {
      rule: "wording",
      tier: "suggestion",
      reason: "first_person",
      itemIds: [3],
      wordIndex: 0,
    },
  ]);
});

const changes = [
  [
    "section order",
    "Education\nBSc in Computing | Example University\n\nAwards\n- Received the Department Project Award.",
    "Awards\n- Received the Department Project Award.\n\nEducation\nBSc in Computing | Example University",
    "order",
    "error",
  ],
  [
    "no result",
    "Reduced p95 latency from 18 ms to 9 ms.",
    "Reduced latency.",
    "no_result",
    "error",
  ],
  [
    "patch counts",
    "Cut lookup time by 40% across 3 projects.",
    "Merged 12 patches across 3 projects.",
    "activity_count",
    "error",
  ],
  [
    "product names",
    "Rust, MySQL, GitHub",
    "Rust, mysql, GitHub",
    "product_case",
    "error",
  ],
  [
    "pronouns",
    "Improved indexing throughput by 80%.",
    "I improved indexing throughput by 80%.",
    "first_person",
    "suggestion",
  ],
  [
    "summary",
    "Summary\nMy focus is observability and storage.\n\n",
    "",
    "missing_summary",
    "suggestion",
  ],
  [
    "date format",
    "Jan 2025 - Jun 2025",
    "2025-01 - 2025-06",
    "mixed_formats",
    "suggestion",
  ],
  [
    "invalid dates",
    "Jan 2025 - Jun 2025",
    "Jan 2025 - Dec 2024",
    "invalid_range",
    "suggestion",
  ],
  [
    "newest first",
    "Jun 2024 - Aug 2024",
    "Jul 2025 - Aug 2025",
    "newest_first",
    "suggestion",
  ],
  ["missing dates", " | Jan 2025 - Jun 2025", "", "missing_date", "suggestion"],
  [
    "long bullet",
    "Received the Department Project Award.",
    `Received the ${"annual departmental ".repeat(14)}Project Award.`,
    "long_bullet",
    "suggestion",
  ],
];

for (const [name, from, to, reason, tier] of changes) {
  test(`one change to the golden resume triggers only ${name}`, () => {
    const changed = sample.replace(from, to);
    assert.notEqual(changed, sample);
    const result = report(changed);
    const expected =
      name === "summary" ? [reason] : ["first_person", reason].sort();
    assert.deepEqual(reasons(result), expected);
    assert.equal(
      result.findings.find((finding) => finding.reason === reason).tier,
      tier,
    );
  });
}

test("an ambiguous or overlapping full-time history asks the candidate to choose a group", () => {
  const changed = sample.replace(
    "Intern | Example Systems",
    "Engineer | Example Systems",
  );
  assert.equal(report(changed).group, null);
  assert.equal(report(changed).assessOrder, false);
  const full = changed
    .replace("Engineer |", "Engineer (Full-time) |")
    .replace("Jan 2025 - Jun 2025", "Jan 2022 - Jan 2025");
  assert.equal(report(full).group, "experienced");
  assert.deepEqual(reasons(report(full)), [
    "first_person",
    "newest_first",
    "order",
  ]);
  const overlap = full.replace(
    "Intern | Example Observatory",
    "Engineer (Full-time) | Example Observatory",
  );
  assert.equal(report(overlap).group, null);
  assert.equal(report(overlap, { group: "early" }).assessOrder, true);
});

test("unclassified sections withhold an order assessment until classified", () => {
  const resume = decomposeResume(sample.replace("Awards\n", "RECOGNITION\n"));
  const section = resume.sections.find(({ kind }) => kind === "unknown");
  assert.equal(assessResume(resume, { today }).assessOrder, false);
  assert.equal(
    assessResume(resume, {
      today,
      classifications: new Map([[section.id, "awards"]]),
    }).assessOrder,
    true,
  );
});

test("operator transforms distinguish small icons from portraits", () => {
  const ops = {
    save: 10,
    restore: 11,
    transform: 12,
    paintImageXObject: 85,
    paintInlineImageXObject: 86,
    paintInlineImageXObjectGroup: 87,
    paintImageXObjectRepeat: 88,
    paintFormXObjectBegin: 74,
    paintFormXObjectEnd: 75,
  };
  const icon = {
    fnArray: [10, 12, 85, 11],
    argsArray: [[], [12, 0, 0, 12, 0, 0], ["image", 300, 300], []],
  };
  const page = { userUnit: 1, view: [0, 0, 612, 792] };
  assert.equal(hasPortrait(icon, ops, page), false);
  const portrait = {
    fnArray: [...icon.fnArray, 74, 12, 85, 75],
    argsArray: [
      ...icon.argsArray,
      [[0, 2, -2, 0, 0, 0]],
      [32, 0, 0, 45, 0, 0],
      ["image", 300, 300],
      [],
    ],
  };
  assert.equal(hasPortrait(portrait, ops, page), true);
  const background = {
    fnArray: [12, 85],
    argsArray: [
      [612, 0, 0, 792, 0, 0],
      ["background", 612, 792],
    ],
  };
  assert.equal(hasPortrait(background, ops, page), false);
  const pdf = { ...decomposeResume(sample), hasPhoto: true };
  assert.deepEqual(reasons(assessResume(pdf, { today })), [
    "first_person",
    "portrait",
  ]);
});

test("counts in labeled notes do not count as achievements", () => {
  assert.deepEqual(achievementNumbers("Patches: 14 and projects: 3"), {
    count: true,
    other: false,
    clear: false,
  });
  assert.deepEqual(achievementNumbers("Patches: 14, reduced latency by 23%"), {
    count: true,
    other: true,
    clear: true,
  });
  assert.equal(
    report(
      sample.replace(
        "Improved indexing throughput by 80%.",
        "Handled deployment 114.",
      ),
    ).uncertainResults,
    true,
  );
});

test("seniority counts both endpoint months and keeps ambiguous month ranges open", () => {
  const fullTime = (date) =>
    report(
      sample.replace(
        "Intern | Example Systems | Jan 2025 - Jun 2025",
        `Full-time Contractor | Example Systems | ${date}`,
      ),
    );
  assert.equal(fullTime("Jan 2019 - Dec 2020").group, "experienced");
  assert.equal(fullTime("01/2019-12/2020").group, "experienced");
  assert.equal(fullTime("2024-1 - 2025-12").group, "experienced");
  assert.equal(fullTime("2019 - 2020").group, null);
  assert.equal(fullTime("2019 - 2019").group, "early");
  assert.equal(fullTime("2019 - Mar 2019").group, "early");
});

test("years and versions alone are not achievements", () => {
  assert.equal(
    achievementNumbers("Maintained legacy services from the 1990s").clear,
    false,
  );
  assert.equal(
    achievementNumbers("Merged 12 patches in 2024 for v2.4").other,
    false,
  );
  assert.equal(
    achievementNumbers("Worked on the platform from 2019 to 2021").clear,
    false,
  );
});

test("decade shorthand is distinct from an elapsed duration", () => {
  for (const text of [
    "Worked in the 90s",
    "Started in '90s",
    "Started in my 20s",
    "Used since the 1990's",
  ]) {
    assert.equal(achievementNumbers(text).clear, false, text);
  }
  assert.equal(achievementNumbers("Reduced startup time to 30 s").clear, true);
});

test("wording handles product possessives and first-person contractions", () => {
  const affected = sample
    .replace(
      "My focus is observability and storage.",
      "I'm focused on observability and storage.",
    )
    .replace(
      "Improved indexing throughput by 80%.",
      "Improved github's indexing throughput by 80% in Phase I.",
    );
  assert.deepEqual(reasons(report(affected)), ["first_person", "product_case"]);
});

test("contractor status alone does not establish hours or seniority", () => {
  const result = report(
    sample.replace("Intern | Example Systems", "Contractor | Example Systems"),
  );
  assert.equal(result.group, null);
  assert.equal(result.assessOrder, false);
});

test("a share of something is not a result and a qualified count is still a count", () => {
  assert.equal(
    achievementNumbers("Familiar with 90% of the technology stack").clear,
    false,
  );
  assert.deepEqual(
    reasons(
      report(
        sample.replace(
          "Cut lookup time by 40% across 3 projects.",
          "Merged 12 patches across 3 different projects.",
        ),
      ),
    ),
    ["activity_count", "first_person"],
  );
});

test("a header-only unknown section does not withhold the order assessment", () => {
  for (const header of [
    "SENIOR SOFTWARE ENGINEER",
    " alex@example.invalid\n +1 555 0100",
  ]) {
    const resume = decomposeResume(
      sample.replace(/^([^\n]*\n)/u, `$1${header}\n`),
    );
    assert.equal(assessResume(resume, { today }).assessOrder, true, header);
  }
});

test("a letter-spaced unknown heading withholds the order assessment", () => {
  const resume = decomposeResume(
    sample.replace("Awards\n", "R E C O G N I T I O N\n"),
  );
  assert.equal(assessResume(resume, { today }).assessOrder, false);
});
