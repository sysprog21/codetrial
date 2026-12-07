import { test } from "node:test";
import assert from "node:assert/strict";
import { decomposeResume } from "../../web/resume-document.js";

const at = (str, x, y, height = 10, width = (str.length * height) / 2) => ({
  str,
  transform: [height, 0, 0, height, x, y],
  width,
  height,
  hasEOL: true,
});

test("positioned sections are read by column with dates and wrapped bullets attached", () => {
  const document = decomposeResume([
    at("Alex Example", 42, 760, 20),
    at("EDUCATION", 42, 710, 13),
    at("Berufserfahrung", 218, 710, 13),
    at("BSc, Example University", 42, 689),
    at("Engineer | Example Works", 218, 689),
    at("2023 - 2025", 490, 689),
    at("\uf0b7 Halved processing time", 218, 671),
    at("from 8 ms to 4 ms.", 230, 659),
    at("TECHNICAL SKILLS", 42, 657, 13),
    at("Rust, C++", 42, 635),
    at("P R O J E C T S", 218, 628, 13),
    at("Storage engine", 218, 606),
    at("\u2022 Indexed 8 GB of logs", 218, 590),
  ]);
  assert.deepEqual(
    document.sections.map(({ kind }) => kind),
    ["education", "skills", "work", "projects"],
  );
  assert.deepEqual(
    document.sections[2].entries.map(
      ({ title, organization, date, items }) => ({
        title,
        organization,
        date,
        items: items.map(({ text }) => text),
      }),
    ),
    [
      {
        title: "Engineer",
        organization: "Example Works",
        date: "2023 - 2025",
        items: ["Halved processing time from 8 ms to 4 ms."],
      },
    ],
  );
  assert.equal(
    document.sections[3].entries[0].items[0].text,
    "Indexed 8 GB of logs",
  );
});

test("text resumes distinguish contact, headings, entries and wrapped items", () => {
  const document = decomposeResume(
    [
      "Alice Example",
      "alice@example.invalid",
      "Projects",
      "Fast index | Sample Lab | Jan 2025 - Mar 2025",
      "- Indexed 8 GB in 2 s",
      "  on a laptop.",
      "- Cut space by 40%.",
      "",
      "Selected Writing",
      "- Notes on compilers",
    ].join("\n"),
  );
  assert.deepEqual(
    document.sections.map(({ kind }) => kind),
    ["projects", "unknown"],
  );
  const [entry] = document.sections[0].entries;
  assert.equal(entry.title, "Fast index");
  assert.equal(entry.organization, "Sample Lab");
  assert.equal(entry.date, "Jan 2025 - Mar 2025");
  assert.deepEqual(
    entry.items.map(({ text }) => text),
    ["Indexed 8 GB in 2 s on a laptop.", "Cut space by 40%."],
  );
  const ids = document.sections.flatMap((section) => [
    section.id,
    ...section.entries.flatMap(({ id, items }) => [
      id,
      ...items.map((item) => item.id),
    ]),
  ]);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(ids.every(Number.isSafeInteger));
});

test("dates on title lines and standalone dates preserve title and organization", () => {
  const document = decomposeResume(
    [
      "Work Experience",
      "Senior Engineer - Example Lab 2021 - Present",
      "- Halved memory use",
      "Developer",
      "Example Studio",
      "2019 - 2021",
      "- Cut latency by 20%",
    ].join("\n"),
  );
  assert.deepEqual(
    document.sections[0].entries.map(({ title, organization, date, items }) => [
      title,
      organization,
      date,
      items.map(({ text }) => text),
    ]),
    [
      [
        "Senior Engineer",
        "Example Lab",
        "2021 - Present",
        ["Halved memory use"],
      ],
      ["Developer", "Example Studio", "2019 - 2021", ["Cut latency by 20%"]],
    ],
  );
});

const outline = ({ sections }) =>
  sections.map(({ kind, heading, entries }) => [
    kind === "unknown" ? heading : kind,
    entries.flatMap(({ title, date, items }) => [
      ...(title || date
        ? [`# ${[title, date].filter(Boolean).join(" @ ")}`]
        : []),
      ...items.map(({ text }) => text),
    ]),
  ]);

test("a bullet glyph exported as its own item still starts that bullet", () => {
  const document = decomposeResume([
    at("Alex Example", 42, 760, 20),
    at("WORK EXPERIENCE", 42, 720, 13),
    at("Engineer | Example Works", 42, 700),
    at("2023 - 2025", 490, 700),
    at("", 50, 684, 10, 4),
    at("Cut build time by 40%", 72, 684),
    at("", 50, 670, 10, 4),
    at("Shipped 3 releases", 72, 670),
  ]);
  assert.deepEqual(outline(document), [
    [
      "work",
      [
        "# Engineer @ 2023 - 2025",
        "Cut build time by 40%",
        "Shipped 3 releases",
      ],
    ],
  ]);
});

test("two sections side by side above a full-width section are read in page order", () => {
  const document = decomposeResume([
    at("Alex Example", 42, 760, 20),
    at("EDUCATION", 42, 720, 13),
    at("AWARDS", 320, 720, 13),
    at("BSc Example University", 42, 700),
    at("Best paper award 2022", 320, 700),
    at("WORK EXPERIENCE", 42, 660, 13),
    at("Engineer | Example Works", 42, 640),
    at("2023 - 2025", 490, 640),
    at(
      "• Cut build time by 40% across the monorepo and every CI pipeline",
      50,
      624,
    ),
  ]);
  assert.deepEqual(outline(document), [
    ["education", ["BSc Example University"]],
    ["awards", ["Best paper award 2022"]],
    [
      "work",
      [
        "# Engineer @ 2023 - 2025",
        "Cut build time by 40% across the monorepo and every CI pipeline",
      ],
    ],
  ]);
});

test("a full-width summary does not stop the columns below it from splitting", () => {
  const document = decomposeResume([
    at("Alex Example", 42, 760, 20),
    at("SUMMARY", 42, 730, 13),
    at(
      "Systems engineer focused on storage and latency work across the stack.",
      42,
      714,
    ),
    at("TECHNICAL SKILLS", 42, 690, 13),
    at("WORK EXPERIENCE", 220, 690, 13),
    at("Rust, MySQL, GitHub", 42, 672),
    at("Engineer | Example Works", 220, 672),
    at("2023 - 2025", 480, 672),
    at("• Cut latency by 40%.", 220, 656),
  ]);
  assert.deepEqual(outline(document), [
    [
      "summary",
      [
        "Systems engineer focused on storage and latency work across the stack.",
      ],
    ],
    ["skills", ["Rust, MySQL, GitHub"]],
    ["work", ["# Engineer @ 2023 - 2025", "Cut latency by 40%."]],
  ]);
});

test("a main-column date on a sidebar line's baseline stays in the main column", () => {
  const document = decomposeResume([
    at("Alex Example", 42, 760, 20),
    at("EDUCATION", 42, 720, 13),
    at("WORK EXPERIENCE", 218, 720, 13),
    at("Engineer | Example Works", 218, 704),
    at("Example University", 42, 690),
    at("2021 - 2023", 490, 690),
    at("• Cut build time by 40%", 218, 674),
  ]);
  assert.deepEqual(outline(document), [
    ["education", ["Example University"]],
    ["work", ["# Engineer @ 2021 - 2023", "Cut build time by 40%"]],
  ]);
});

test("sidebar lines above the sidebar's first heading join no main-column bullet", () => {
  const document = decomposeResume([
    at("Alex Example", 42, 760, 20),
    at("WORK EXPERIENCE", 42, 720, 13),
    at("Engineer | Example Works", 42, 700),
    at("2023 - 2025", 300, 700),
    at("• Cut latency by 40%.", 42, 684),
    at("Alex Example | alex@example.invalid", 380, 720),
    at("+1 555-0199", 380, 706),
    at("TECHNICAL SKILLS", 380, 680, 13),
    at("Rust, MySQL", 380, 664),
  ]);
  assert.deepEqual(outline(document), [
    ["work", ["# Engineer @ 2023 - 2025", "Cut latency by 40%."]],
    ["skills", ["Rust, MySQL"]],
  ]);
});

test("a wrapped line flush with its bullet continues that bullet", () => {
  const document = decomposeResume([
    at("PROJECTS", 42, 720, 13),
    at("Log store", 42, 700),
    at("- Built a distributed log store that cut tail latency", 42, 684),
    at("by 50% across ten nodes.", 42, 670),
    at("- Wrote the compaction scheduler.", 42, 656),
  ]);
  assert.deepEqual(outline(document), [
    [
      "projects",
      [
        "# Log store",
        "Built a distributed log store that cut tail latency by 50% across ten nodes.",
        "Wrote the compaction scheduler.",
      ],
    ],
  ]);
});

test("a letter-spaced heading outside the lexicon is still a heading", () => {
  const document = decomposeResume(
    [
      "Alex Example",
      "EDUCATION",
      "BSc, Example University 2020 - 2024",
      "R E C O G N I T I O N",
      "- Dean's list",
    ].join("\n"),
  );
  assert.deepEqual(outline(document), [
    ["education", ["# BSc, Example University @ 2020 - 2024"]],
    ["R E C O G N I T I O N", ["Dean's list"]],
  ]);
});
