import { test } from "node:test";
import assert from "node:assert/strict";
import { decomposeResume, monthNumber } from "../../web/resume-document.js";
import { projectPair, textItem as at } from "./resume-fixture.js";

for (const date of [
  "2026",
  "Spring 2026",
  "Summer 2026",
  "Fall 2026",
  "Autumn 2026",
  "Winter 2026",
  "Fr\u00fchling 2026",
  "Sommer 2026",
  "Herbst 2026",
  "Present",
  "Jan 2026 - Mar 2026",
  "Mar. 2026",
  "Sept. 2025",
  "03/2026",
  "2026-03",
]) {
  for (const [layout, x] of [
    ["adjacent", 225],
    ["right-aligned", 430],
  ]) {
    for (const splitTitle of [false, true]) {
      test(`projects stay separate with ${layout} ${date}, split title ${splitTitle}`, () => {
        const { entries } = decomposeResume(
          projectPair(date, x, { splitTitle }),
        ).sections[0];
        const range = date === "Jan 2026 - Mar 2026";
        assert.deepEqual(
          entries.map(({ title, date: parsedDate, items }) => [
            title,
            parsedDate,
            items.map(({ text }) => text),
          ]),
          [
            ["Alpha Service", "Oct 2025 - Nov 2025", ["Built a feature."]],
            [
              range ? "Beta Service" : `Beta Service ${date}`,
              range ? date : "",
              ["Reduced latency to 15 ms."],
            ],
          ],
        );
      });
    }
  }
}

for (const splitTitle of [false, true]) {
  test(`a project without bullets does not consume the next header, split ${splitTitle}`, () => {
    const { entries } = decomposeResume(
      projectPair("2026", 430, { splitTitle, alphaBullet: false }),
    ).sections[0];
    assert.deepEqual(
      entries.map(({ title, organization, date, items }) => [
        title,
        organization,
        date,
        items.map(({ text }) => text),
      ]),
      [
        ["Alpha Service", "", "Oct 2025 - Nov 2025", []],
        ["Beta Service 2026", "", "", ["Reduced latency to 15 ms."]],
      ],
    );
  });
}

for (const [alphaDate, betaDate] of [
  ["2025", "2026"],
  ["Present", "Spring 2026"],
  ["Mar 2025", "Jan 2026"],
]) {
  for (const [splitTitle, dateX] of [
    [false, 225],
    [false, 430],
    [true, 225],
    [true, 430],
  ]) {
    for (const alphaBullet of [true, false]) {
      test(`single labels ${alphaDate} and ${betaDate} establish their date column, split ${splitTitle}, date x ${dateX}, first bullet ${alphaBullet}`, () => {
        const { entries } = decomposeResume(
          projectPair(betaDate, dateX, {
            splitTitle,
            alphaBullet,
            alphaDate,
            compact: true,
          }),
        ).sections[0];
        assert.deepEqual(
          entries.map(({ title, organization, date, items }) => [
            title,
            organization,
            date,
            items.map(({ text }) => text),
          ]),
          [
            [
              `Alpha Service ${alphaDate}`,
              "",
              "",
              alphaBullet ? ["Built a feature."] : [],
            ],
            [`Beta Service ${betaDate}`, "", "", ["Reduced latency to 15 ms."]],
          ],
        );
      });
    }
  }
}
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

/// Reads `rows` as the rest of a project whose dates sit in a right-aligned
/// column, and expects `lines` in its outline.
function assertAlphaProject(rows, lines) {
  const document = decomposeResume([
    at("Projects", 40, 750, 14),
    at("Alpha Service", 40, 725),
    at("Oct 2025 - Nov 2025", 430, 725),
    ...rows,
  ]);
  assert.deepEqual(outline(document), [
    ["projects", ["# Alpha Service @ Oct 2025 - Nov 2025", ...lines]],
  ]);
}

for (const parts of [
  ["Built service in", "2026"],
  ["Reduced latency by", "40%."],
  ["Reduced latency by 40%.", "Source"],
  ["Reduced latency by", "40%.", "Source"],
  ["Reduced latency by", "40%. Source"],
  ["Implementation language", "Rust"],
  ["Implementation language", "Shipped 2026"],
  ["Runtime", "Version 2026"],
  ["Status", "Released 2026"],
  ["Reduced latency by", "40%.", "2026"],
  ["Reduced latency by", "40%. Source", "2026"],
]) {
  test(`a split PDF detail ${parts.join(" | ")} stays in its project`, () => {
    assertAlphaProject(
      [
        at("- Built a feature.", 40, 708),
        ...parts.map((part, index) =>
          at(part, [40, 230, 430][index], 690, 10, 120),
        ),
        at("- Added a cache.", 40, 674),
      ],
      ["Built a feature.", parts.join(" "), "Added a cache."],
    );
  });
}

for (const title of [
  "Dr. Watson",
  "St. Louis Transit",
  "Acme Inc. Platform",
  "U.S. Transit",
  "Acme Inc.",
  "U.S.",
  "J. Smith Platform",
  "A. B. Index",
]) {
  test(`project title ${title} uses the section date column`, () => {
    assertAlphaProject(
      [
        at("- Built a feature.", 40, 708),
        at(title, 40, 690),
        at("2026", 430, 690),
        at("- Added a cache.", 40, 674),
      ],
      ["Built a feature.", `# ${title} 2026`, "Added a cache."],
    );
  });
}
test("a wrapped bullet does not create a paragraph gap before a detail year", () => {
  assertAlphaProject(
    [
      at("- Built a feature that", 40, 708),
      at("used a local cache.", 52, 696),
      at("Built service in", 40, 680, 10, 120),
      at("2026", 230, 680),
      at("- Added a cache.", 40, 664),
    ],
    [
      "Built a feature that used a local cache.",
      "Built service in 2026",
      "Added a cache.",
    ],
  );
});

test("a split season label uses its complete right-aligned date column", () => {
  const document = decomposeResume([
    at("Projects", 40, 750, 14),
    at("Alpha Service", 40, 725),
    at("Oct 2025 - Nov 2025", 430, 725, 10, 130),
    at("- Built a feature.", 40, 708),
    at("Dr. Watson", 40, 690),
    at("Spring", 480, 690, 10, 40),
    at("2026", 540, 690, 10, 20),
    at("- Added a cache.", 40, 674),
  ]);
  assert.deepEqual(outline(document), [
    [
      "projects",
      [
        "# Alpha Service @ Oct 2025 - Nov 2025",
        "Built a feature.",
        "# Dr. Watson Spring 2026",
        "Added a cache.",
      ],
    ],
  ]);
});

test("a multi-run detail with a distant year is not an adjacent project label", () => {
  assertAlphaProject(
    [
      at("- Built a feature.", 40, 707),
      at("Built", 40, 689, 10, 35),
      at("service in", 110, 689, 10, 50),
      at("2026", 230, 689),
      at("- Added a cache.", 40, 671),
    ],
    ["Built a feature.", "Built service in 2026", "Added a cache."],
  );
});

test("a split indented PDF row continues its project bullet", () => {
  assertAlphaProject(
    [
      at("- Built a caching layer for the", 40, 708, 10, 250),
      at("search service", 52, 696, 10, 100),
      at("(Redis)", 190, 696, 10, 60),
      at("- Added a cache.", 40, 680, 10, 250),
    ],
    ["Built a caching layer for the search service (Redis)", "Added a cache."],
  );
});

for (const [label, x] of [
  ["Spring", 52],
  ["spring of", 40],
]) {
  test(`a date row keeps later wraps in its bullet at x ${x}`, () => {
    assertAlphaProject(
      [
        at("- Built the service by", 40, 708, 10, 250),
        at(label, x, 696, 10, 100),
        at("2026", 190, 696, 10, 60),
        at("and shipped it to users.", x, 684, 10, 150),
        at("- Added a cache.", 40, 668, 10, 250),
      ],
      [
        `Built the service by ${label} 2026 and shipped it to users.`,
        "Added a cache.",
      ],
    );
  });
}

test("a new date-labelled detail keeps its following lowercase wrap", () => {
  assertAlphaProject(
    [
      at("- Built a feature.", 40, 708),
      at("Built service in", 40, 690, 10, 120),
      at("2026", 430, 690),
      at("and shipped it to users.", 40, 678),
      at("- Added a cache.", 40, 662),
    ],
    [
      "Built a feature.",
      "Built service in 2026 and shipped it to users.",
      "Added a cache.",
    ],
  );
});

test("a bullet glyph or hyphen exported as its own item still starts that bullet", () => {
  for (const marker of ["", "-"]) {
    const document = decomposeResume([
      at("Alex Example", 42, 760, 20),
      at("WORK EXPERIENCE", 42, 720, 13),
      at("Engineer | Example Works", 42, 700),
      at("2023 - 2025", 490, 700),
      at(marker, 50, 684, 10, 4),
      at("Cut build time by 40%", 72, 684),
      at(marker, 50, 670, 10, 4),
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
  }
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

// The PDF draws the markers, so no line has one. A "+" row continues an item.
const kafka = "Moved search to Kubernetes, Docker, PostgreSQL, Redis and Kafka";
const profile = "alex@example.invalid, https://example.invalid/alex/work";
for (const [name, ...rows] of [
  ["wraps", [kafka, 500], ["+Prometheus, cutting p95", 99], ["+by 9 ms.", 40]],
  // 30 points left: room for "HNSW" at the average width, not as drawn.
  ["counts its capitals wider", [kafka, 482], ["+HNSW search.", 60]],
  // 80 points left: room for a word with one capital.
  ["had room above", [kafka, 432], ["Collaborated on design", 110]],
  ["follows a short last line", [kafka, 512], ["+and Go", 50], ["Led QA", 30]],
  ["follows a paragraph gap", [kafka, 512], ["Beta Service", 60, 675]],
  ["follows a contact detail", [profile, 512], ["Wrote tests.", 60]],
  ["is a contact detail", [kafka, 512], ["Email: a@example.invalid", 120]],
  ["follows a date", [`${kafka}, Jun 2028`, 512], ["Advisor: A. Example", 95]],
]) {
  test(`a flush capitalized line that ${name}`, () => {
    const document = decomposeResume([
      at("EXPERIENCE", 42, 738, 13),
      at("Engineer | Example Co", 42, 725, 10, 100),
      at("Jan 2025 - Jun 2025", 476, 725, 10, 94),
      at("Ran the on-call rotation for the platform.", 58, 714, 10, 512),
      ...rows.map(([text, width, y], row) =>
        at(text.replace("+", ""), 58, y ?? 703 - row * 9, 10, width),
      ),
    ]);
    const lines = rows.map(([text]) => text).join("\n");
    const items = outline(document)[0][1].slice(2).join("\n");
    assert.equal(items, lines.replaceAll("\n+", " "));
  });
}

test("a column's margin is its own, from lines ending near it", () => {
  const document = decomposeResume([
    at("SUMMARY", 42, 760, 13),
    at("Engineer who builds search and billing services.", 42, 748, 10, 510),
    at("Runs them in production.", 42, 737, 10, 508),
    at("EXPERIENCE", 42, 710, 13),
    at("SKILLS", 400, 710, 13),
    at("Ran the first rollout.", 42, 698, 10, 310),
    at(kafka, 42, 687, 10, 330),
    at("Prometheus", 42, 676, 10, 55),
    at("Rust, C", 400, 698, 10, 40),
  ]);
  assert.equal(outline(document)[1][1][1], `${kafka} Prometheus`);
});

// No line of these resumes wraps: each item is one line of the PDF.
const cost =
  "Built the billing pipeline on Kafka and Postgres, cutting cost 40%";
const header = (org, title, date, y) => [
  ...(org ? [at(org, 42, y + 12)] : []),
  at(title, 42, y, 10, 100),
  at(date, 476, y, 10, 94),
];
for (const [name, expected, ...lines] of [
  [
    "a sidebar of short labels",
    "Best Paper Award, ICSE; Google Summer of Code; ACM ICPC Regional Finalist",
    at("EXPERIENCE", 42, 710, 13),
    at("AWARDS", 400, 710, 13),
    at("Best Paper Award, ICSE", 400, 689, 10, 126),
    at("Google Summer of Code", 400, 676, 10, 125),
    at("ACM ICPC Regional Finalist", 400, 663, 10, 128),
  ],
  [
    "a page whose widest line is alone at its edge",
    "Wrote the resume reader.; Led the (key-update) rollback fix for the team; Built a parser",
    at("Projects", 72, 704, 12, 47),
    at("Wrote the resume reader.", 72, 696, 12, 160),
    at("Led the (key-update) rollback fix for the team", 72, 688, 12, 260),
    at("Built a parser", 72, 672, 12, 75),
  ],
  [
    "a dated header that alone reaches the edge",
    `# Engineer @ 2024 - 2025; ${cost}; Collaborated with design`,
    at("EXPERIENCE", 42, 750, 13),
    at("Engineer | Example Co", 42, 725, 10, 478),
    at("2024 - 2025", 540, 725, 10, 30),
    at(cost, 42, 713, 10, 470),
    at("Collaborated with design", 42, 702, 10, 120),
  ],
  ...["- ", ""].map((marker) => [
    `a project header below a full line, marker "${marker}"`,
    `# Alpha Service @ Oct 2025 - Nov 2025; ${cost}; # Beta Service 2026; Added a cache.`,
    at("Projects", 42, 750, 14),
    ...header("", "Alpha Service", "Oct 2025 - Nov 2025", 725),
    at(marker + cost, 42, 708, 10, 528),
    ...header("", "Beta Service", "2026", 696),
    at("- Added a cache.", 42, 680),
  ]),
  ...["- ", ""].map((marker) => [
    `an organization above its title, marker "${marker}"`,
    `# Engineer @ Jan 2025 - Jun 2025; ${cost}; # Engineer @ Jan 2023 - Dec 2024; Wrote integration tests.`,
    at("EXPERIENCE", 42, 750, 13),
    ...header("Example Corp", "Engineer", "Jan 2025 - Jun 2025", 725),
    at(marker + cost, 42, 713, 10, 528),
    ...header("Other Corp", "Engineer", "Jan 2023 - Dec 2024", 690),
    at(`${marker}Wrote integration tests.`, 42, 678),
  ]),
  ...[
    ["- ", "", 10],
    ["", "- ", 10],
    ["", "", 12],
  ].map(([above, below, size]) => [
    `an undated ${size}-point role between "${above}" and "${below}" lines`,
    `# Engineer @ Jan 2025 - Jun 2025; ${cost}; ${below || size > 10 ? "# " : ""}Senior Engineer II, Platform; Led the migration.`,
    at("EXPERIENCE", 42, 738, 13),
    ...header("", "Engineer | Example Co", "Jan 2025 - Jun 2025", 725),
    at(above + cost, 42, 713, 10, 528),
    at("Senior Engineer II, Platform", 42, 698, size),
    at(`${below}Led the migration.`, 42, 686),
  ]),
  [
    "labelled skills lists",
    "Inference: PyTorch, Transformers, vLLM, Ray; Systems: Linux, Kubernetes, Docker, Redis",
    at("TECHNICAL SKILLS", 42, 738, 13),
    at("Inference: PyTorch, Transformers, vLLM, Ray", 42, 722, 10, 528),
    at("Systems: Linux, Kubernetes, Docker, Redis", 42, 710, 10, 520),
  ],
]) {
  test(`${name} keeps its lines apart`, () => {
    const items = outline(decomposeResume(lines)).at(-1)[1];
    assert.equal(items.join("; "), expected);
  });
}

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

test("every English and German month spelling names its own month", () => {
  const spellings = [
    ["Jan", "January", "Januar"],
    ["Feb", "February", "Februar"],
    ["Mar", "March", "M\u00e4r", "M\u00e4rz"],
    ["Apr", "April"],
    ["May", "Mai"],
    ["Jun", "June", "Juni"],
    ["Jul", "July", "Juli"],
    ["Aug", "August"],
    ["Sep", "Sept", "September"],
    ["Oct", "October", "Okt", "Oktober"],
    ["Nov", "November"],
    ["Dec", "December", "Dez", "Dezember"],
  ];
  for (const [month, words] of spellings.entries()) {
    for (const word of words) assert.equal(monthNumber(word), month, word);
  }
  assert.equal(monthNumber("Marz"), -1);
});

test("a two-line entry header is one entry with its organization", () => {
  const bullet = "- Reduced p95 latency from 18 ms to 9 ms.";
  for (const source of [
    `Work Experience\nSoftware Engineer | Jan 2024 - Present\nAcme Systems | San Francisco, CA\n${bullet}`,
    `Work Experience\nAcme Systems | San Francisco, CA\nSoftware Engineer | Jan 2024 - Present\n${bullet}`,
    [
      at("Alex Example", 42, 760, 20),
      at("WORK EXPERIENCE", 42, 720, 13),
      at("Software Engineer", 42, 700),
      at("Jan 2024 - Present", 460, 700),
      at("Acme Systems", 42, 688),
      at("San Francisco, CA", 460, 688),
      at(`• ${bullet.slice(2)}`, 42, 676),
    ],
  ]) {
    const document = decomposeResume(source);
    assert.deepEqual(
      document.sections[0].entries.map(({ title, organization, date }) => [
        title,
        organization,
        date,
      ]),
      [
        [
          "Software Engineer",
          "Acme Systems | San Francisco, CA",
          "Jan 2024 - Present",
        ],
      ],
    );
    assert.deepEqual(outline(document)[0][1].slice(1), [bullet.slice(2)]);
  }
});

test("a PDF column keeps its lines across gaps, unknown headings and dates", () => {
  const name = at("Alex Example", 42, 760, 20);
  const cases = [
    [
      [
        name,
        at("WORK EXPERIENCE", 42, 720, 13),
        at("Engineer | Example Works", 42, 704),
        at("2022 - 2024", 300, 704),
        at("• Cut cost by 9%.", 42, 690),
        at("Engineer | Other Works", 42, 640),
        at("2020 - 2022", 300, 640),
        at("• Halved memory usage.", 42, 626),
        at("EDUCATION", 380, 720, 13),
        at("BSc Example University", 380, 704),
        at("TECHNICAL SKILLS", 380, 640, 13),
        at("Rust, C++", 380, 624),
      ],
      [
        [
          "work",
          [
            "# Engineer @ 2022 - 2024",
            "Cut cost by 9%.",
            "# Engineer @ 2020 - 2022",
            "Halved memory usage.",
          ],
        ],
        ["education", ["BSc Example University"]],
        ["skills", ["Rust, C++"]],
      ],
    ],
    [
      [
        name,
        at("CONTACT", 42, 720, 13),
        at("alex@example.invalid", 42, 704),
        at("San Francisco, CA", 42, 690),
        at("WORK EXPERIENCE", 220, 720, 13),
        at("Engineer | Example Works", 220, 704),
        at("2022 - 2024", 480, 704),
        at("• Cut cost by 9%.", 220, 690),
      ],
      [
        ["CONTACT", ["alex@example.invalid", "San Francisco, CA"]],
        ["work", ["# Engineer @ 2022 - 2024", "Cut cost by 9%."]],
      ],
    ],
    [
      [
        name,
        at("WORK EXPERIENCE", 42, 720, 13),
        at("Engineer | Example Works", 42, 704),
        at("• Cut cost by 9%.", 42, 690),
        at("EDUCATION", 380, 720, 13),
        at("BSc Computer Science", 380, 704),
        at("Example University", 380, 690),
        at("2020 - 2024", 380, 676),
      ],
      [
        ["work", ["# Engineer", "Cut cost by 9%."]],
        ["education", ["# BSc Computer Science @ 2020 - 2024"]],
      ],
    ],
    [
      [
        name,
        at("EDUCATION", 42, 720, 13),
        at("AWARDS", 320, 720, 13),
        at("BSc Example University", 42, 700),
        at("Best paper award 2022", 320, 700),
        at("CERTIFICATIONS", 42, 660, 13),
        at("Example Cloud Architect", 42, 644),
        at("WORK EXPERIENCE", 42, 600, 13),
        at("Engineer | Example Works", 42, 584),
        at("2023 - 2025", 490, 584),
        at("• Cut cost by 9%.", 42, 570),
      ],
      [
        ["education", ["BSc Example University"]],
        ["awards", ["Best paper award 2022"]],
        ["CERTIFICATIONS", ["Example Cloud Architect"]],
        ["work", ["# Engineer @ 2023 - 2025", "Cut cost by 9%."]],
      ],
    ],
    [
      [
        name,
        at("EDUCATION", 42, 720, 13),
        at("BSc Example University", 42, 704),
        at("PROJECTS", 300, 720, 13),
        at("FastKV", 300, 704),
        at("• Served 1M keys per second.", 300, 690),
        at("MiniShell", 300, 640),
        at("• Cut startup by 40%.", 300, 626),
      ],
      [
        ["education", ["BSc Example University"]],
        [
          "projects",
          [
            "# FastKV",
            "Served 1M keys per second.",
            "# MiniShell",
            "Cut startup by 40%.",
          ],
        ],
      ],
    ],
  ];
  for (const [items, expected] of cases) {
    assert.deepEqual(outline(decomposeResume(items)), expected);
  }
});

test("an entry header leaves a wrapped bullet, a paren and a detail line alone", () => {
  const entries = (text) =>
    decomposeResume(text).sections[0].entries.map(
      ({ title, organization, date, items }) => [
        title,
        organization,
        date,
        items.map(({ text: item }) => item),
      ],
    );
  assert.deepEqual(
    entries(
      "Experience\nEngineer | Acme | 2018 - 2020\n- Built a pipeline that\nscaled to 1M users\nSenior Engineer | 2020 - 2022\n- Cut cost by 9%.",
    ),
    [
      [
        "Engineer",
        "Acme",
        "2018 - 2020",
        ["Built a pipeline that scaled to 1M users"],
      ],
      ["Senior Engineer", "", "2020 - 2022", ["Cut cost by 9%."]],
    ],
  );
  assert.equal(
    entries(
      "Experience\nEngineer (Remote, 2020 - 2022)\n- Cut cost by 9%.",
    )[0][2],
    "",
  );
  assert.deepEqual(
    entries(
      "Education\nB.S. Computer Science | MIT | 2018 - 2022\nGPA 3.9/4.0\n- Teaching assistant",
    )[0][1],
    "MIT",
  );
});
