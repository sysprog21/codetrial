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
    const document = decomposeResume([
      at("Projects", 40, 750, 14),
      at("Alpha Service", 40, 725),
      at("Oct 2025 - Nov 2025", 430, 725),
      at("- Built a feature.", 40, 708),
      ...parts.map((part, index) =>
        at(part, [40, 230, 430][index], 690, 10, 120),
      ),
      at("- Added a cache.", 40, 674),
    ]);
    assert.deepEqual(outline(document), [
      [
        "projects",
        [
          "# Alpha Service @ Oct 2025 - Nov 2025",
          "Built a feature.",
          parts.join(" "),
          "Added a cache.",
        ],
      ],
    ]);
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
    const document = decomposeResume([
      at("Projects", 40, 750, 14),
      at("Alpha Service", 40, 725),
      at("Oct 2025 - Nov 2025", 430, 725),
      at("- Built a feature.", 40, 708),
      at(title, 40, 690),
      at("2026", 430, 690),
      at("- Added a cache.", 40, 674),
    ]);
    assert.deepEqual(outline(document), [
      [
        "projects",
        [
          "# Alpha Service @ Oct 2025 - Nov 2025",
          "Built a feature.",
          `# ${title} 2026`,
          "Added a cache.",
        ],
      ],
    ]);
  });
}
test("a wrapped bullet does not create a paragraph gap before a detail year", () => {
  const document = decomposeResume([
    at("Projects", 40, 750, 14),
    at("Alpha Service", 40, 725),
    at("Oct 2025 - Nov 2025", 430, 725),
    at("- Built a feature that", 40, 708),
    at("used a local cache.", 52, 696),
    at("Built service in", 40, 680, 10, 120),
    at("2026", 230, 680),
    at("- Added a cache.", 40, 664),
  ]);
  assert.deepEqual(outline(document), [
    [
      "projects",
      [
        "# Alpha Service @ Oct 2025 - Nov 2025",
        "Built a feature that used a local cache.",
        "Built service in 2026",
        "Added a cache.",
      ],
    ],
  ]);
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
  const document = decomposeResume([
    at("Projects", 40, 750, 14),
    at("Alpha Service", 40, 725),
    at("Oct 2025 - Nov 2025", 430, 725),
    at("- Built a feature.", 40, 707),
    at("Built", 40, 689, 10, 35),
    at("service in", 110, 689, 10, 50),
    at("2026", 230, 689),
    at("- Added a cache.", 40, 671),
  ]);
  assert.deepEqual(outline(document), [
    [
      "projects",
      [
        "# Alpha Service @ Oct 2025 - Nov 2025",
        "Built a feature.",
        "Built service in 2026",
        "Added a cache.",
      ],
    ],
  ]);
});

test("a split indented PDF row continues its project bullet", () => {
  const document = decomposeResume([
    at("Projects", 40, 750, 14),
    at("Alpha Service", 40, 725),
    at("Oct 2025 - Nov 2025", 430, 725),
    at("- Built a caching layer for the", 40, 708, 10, 250),
    at("search service", 52, 696, 10, 100),
    at("(Redis)", 190, 696, 10, 60),
    at("- Added a cache.", 40, 680, 10, 250),
  ]);
  assert.deepEqual(outline(document), [
    [
      "projects",
      [
        "# Alpha Service @ Oct 2025 - Nov 2025",
        "Built a caching layer for the search service (Redis)",
        "Added a cache.",
      ],
    ],
  ]);
});

for (const [label, x] of [
  ["Spring", 52],
  ["spring of", 40],
]) {
  test(`a date row keeps later wraps in its bullet at x ${x}`, () => {
    const document = decomposeResume([
      at("Projects", 40, 750, 14),
      at("Alpha Service", 40, 725),
      at("Oct 2025 - Nov 2025", 430, 725),
      at("- Built the service by", 40, 708, 10, 250),
      at(label, x, 696, 10, 100),
      at("2026", 190, 696, 10, 60),
      at("and shipped it to users.", x, 684, 10, 150),
      at("- Added a cache.", 40, 668, 10, 250),
    ]);
    assert.deepEqual(outline(document), [
      [
        "projects",
        [
          "# Alpha Service @ Oct 2025 - Nov 2025",
          `Built the service by ${label} 2026 and shipped it to users.`,
          "Added a cache.",
        ],
      ],
    ]);
  });
}

test("a new date-labelled detail keeps its following lowercase wrap", () => {
  const document = decomposeResume([
    at("Projects", 40, 750, 14),
    at("Alpha Service", 40, 725),
    at("Oct 2025 - Nov 2025", 430, 725),
    at("- Built a feature.", 40, 708),
    at("Built service in", 40, 690, 10, 120),
    at("2026", 430, 690),
    at("and shipped it to users.", 40, 678),
    at("- Added a cache.", 40, 662),
  ]);
  assert.deepEqual(outline(document), [
    [
      "projects",
      [
        "# Alpha Service @ Oct 2025 - Nov 2025",
        "Built a feature.",
        "Built service in 2026 and shipped it to users.",
        "Added a cache.",
      ],
    ],
  ]);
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

test("labeled details stay with their school with or without a final period", () => {
  const date = "Sep 2021 – Jun 2025";
  for (const college of [
    "Example College",
    "42 Paris",
    "  42 Paris",
    "  42",
    "  Example College",
    "  IUT de la RÉUNION",
    "  Paris-Saclay University",
    "  iSchool",
    "iSchool, University of Washington",
  ]) {
    for (const [detail, contact] of [
      ["- MSc", false],
      ["Thesis: Evaluation of", false],
      ["Thesis: Model evaluation", false],
      ["Thesis: Model evaluation.", false],
      ["Thesis: Market trends 2010 - 2020", false],
      ["Advisor: Prof. Lin", false],
      ["GPA: 3.9/4.0", false],
      ["Honors: Dean's list", false],
      ["Relevant Coursework: Algorithms", false],
      ["Coursework: Data Structures", false],
      ["Relevant Courses: Operating Systems", false],
      ["Home Address: 10 Example Street", true],
      ["Home Address: 10 Example Street (2019 - 2021)", true],
      ["Mailing Address: 10 Example Street", true],
      ["Postal Address: 10 Example Street", true],
      ["Phone: 555-1234", true],
      ["phone: 555-1234", true],
      ["phone: (415) 555-0123", true],
      ["adresse: Hauptstrasse 22", true],
    ]) {
      for (const middle of [" ", "\n", "\nB.S. in Computing\n"]) {
        const school = college + middle + date;
        const entries = educationEntries("MSc", detail, school, "BSc");
        const [first, next] = entries;
        assert.equal(entries.length, 2);
        assert.equal(first.items.at(-1).text, detail.replace(/^- /u, ""));
        assert.equal(first.items.at(-1).contact, contact);
        assert.equal(next.title, college.trimStart());
        assert.equal(next.organization, middle.trim());
        assert.equal(next.date, date);
      }
    }
  }
});

test("a GPA between a school and its date is the first item", () => {
  const gpa = "GPA: 3.9/4.0";
  const date = "2020 - 2024";
  const degree = "- BSc in Computing";
  for (const title of ["Example College", "42 Paris", "iSchool"]) {
    const [first, school] = educationEntries("- MSc", title, gpa, date, degree);
    assert.equal(first.items.length, 1);
    assert.equal(first.items[0].text, "MSc");
    assert.equal(school.title, title);
    assert.equal(school.organization, "");
    assert.equal(school.date, date);
    assert.equal(school.items.length, 2);
    assert.equal(school.items[0].text, gpa);
    assert.equal(school.items[1].text, "BSc in Computing");
  }
});

test("a degree above a GPA stays with the dated school", () => {
  const gpa = "GPA: 3.9/4.0";
  const date = "2020 - 2024";
  for (const detail of ["", "MSc", "Thesis: Evaluation of"]) {
    const prior = detail ? ["Example University 2025 - Present", detail] : [];
    const title = detail.startsWith("Thesis")
      ? "iOS Developer Academy"
      : "Example College";
    const header =
      (detail === "MSc" ? "  " : "") + title + "\nBSc in Computing";
    const lines = ["Education", ...prior, header, gpa, date, "- Dean's List"];
    const { entries } = decomposeResume(lines.join("\n")).sections[0];
    assert.equal(entries.length, prior.length ? 2 : 1);
    if (prior.length) {
      assert.equal(entries[0].items.length, 1);
      assert.equal(entries[0].items[0].text, detail);
    }
    const school = entries.at(-1);
    assert.equal(school.title, title);
    assert.equal(school.organization, "BSc in Computing");
    assert.equal(school.date, date);
    assert.deepEqual(
      school.items.map((i) => i.text),
      [gpa, "Dean's List"],
    );
  }
});

test("a thesis keeps inline and standalone dates with the degree", () => {
  const header = "Education\nExample University 2025 - Present\nMSc\n";
  const names = ["BERT", "C++", "C#", "U-Net", "3D", "ViT", "GPT-4"];
  const thesis = "Thesis: Evaluation of";
  const wrap = (phrase) => thesis + "\n  " + phrase;
  const date = "2010 - 2020";
  for (const line of [
    thesis,
    "  " + thesis,
    wrap("using reinforcement learning"),
    "  " + wrap("using reinforcement learning"),
    wrap("using data from\n  self-supervised learning"),
    ...["iOS", "iPhone"].map((name) => wrap(name + " applications")),
    ...["BERT models", "3D printing", "iOS", "BERT-base-uncased"].map(wrap),
    ...names.map((name) => wrap(name + "-based models")),
  ]) {
    const text = line.trim().replace(/\n +/gu, " ") + " " + date;
    const items = line.startsWith(" ") ? ["MSc " + text] : ["MSc", text];
    for (const separator of ["\n", " "]) {
      const document = decomposeResume(header + line + separator + date);
      assert.deepEqual(outline(document), [
        ["education", ["# Example University @ 2025 - Present", ...items]],
      ]);
    }
  }
});

const degree = ["Education", "Example University 2025 - Present", "MSc"];
const degreePdf = degree.map((s, i) => at(s, 42, 720 - 18 * i, i ? 10 : 14));

test("separate Honors headings keep their first award after education", () => {
  const honors = "Honors: Best paper award";
  const award = "- National programming contest winner";
  for (const input of [
    [...degree, "", honors, award].join("\n"),
    [...degreePdf, at(honors, 42, 666, 14), at(award, 42, 648)],
    [...degreePdf, at(honors, 42, 648), at(award, 42, 630)],
  ]) {
    assert.deepEqual(outline(decomposeResume(input)), [
      ["education", ["# Example University @ 2025 - Present", "MSc"]],
      ["awards", ["Best paper award", "National programming contest winner"]],
    ]);
  }
});

test("an indented school with its own date starts a new entry", () => {
  const title = "iOS Developer Academy";
  const date = "2020 - 2024";
  const base = [...degreePdf, at("Thesis: Model evaluation.", 42, 666)];
  for (const [rows, expected] of [
    [[title + " " + date], ""],
    [[title, date], ""],
    [[title, "BSc", date], "BSc"],
    [[title, "MBA", date], "MBA"],
    [[title, "CERTIFICATIONS", date]],
    [["CERTIFICATIONS", "Cloud Architect", date]],
    [["CERTIFICATIONS", "Master Electrician", date]],
  ]) {
    const lines = rows.map((s, i) => at(s, 65, 628 - 18 * i, i ? 10 : 14));
    const doc = decomposeResume([...base, ...lines]);
    if (expected === undefined) {
      assert.deepEqual(doc.sections[0], decomposeResume(base).sections[0]);
      const items = rows[0] === title ? [] : [rows[1]];
      assert.deepEqual(outline(doc).at(-1), [
        "CERTIFICATIONS",
        [...items, "# " + date],
      ]);
      continue;
    }
    const school = doc.sections[0].entries[1];
    assert.equal(school.title, title);
    assert.equal(school.organization, expected);
    assert.equal(school.date, date);
  }
});

function educationEntries(...lines) {
  const school = "Example University 2025 - Present";
  const text = ["Education", school, ...lines].join("\n");
  return decomposeResume(text).sections[0].entries;
}

test("a date below a wrapped contact does not start a school", () => {
  for (const lines of [
    ["Address: 10 Example Street", "Unit 4B"],
    ["Address: 10 Example Street", "Apt: 4B"],
    ["Phone: (02) 2345", "6789"],
    ["Phone: +44", "20.7946.0958"],
    ["Phone: 212 555", "12\u200b34"],
    ["Phone: 21\u20602 555", "1234"],
    ["Phone: 06 12 34 56", "78"],
    ["Mobile Number: 2345", "6789"],
    ["Phone: 2345", "6789"],
    ["Alex Example | 2345", "6789"],
    ["Phone: (415)", "555/0123"],
    ["Phone: (415)", "555\u22120123"],
    ["Alex Example | (02) 2345", "6789"],
  ]) {
    const date = lines[0].includes("|") ? "Sep 2010 - Jun 2020" : "2010 - 2020";
    const entries = educationEntries(lines.join("\n  "), date);
    assert.equal(entries.length, 1);
    assert.equal(entries[0].items[0].text, lines.join(" ") + " " + date);
    assert.ok(entries[0].items[0].contact);
  }
});

test("a complete local phone leaves a numeric school separate", () => {
  for (const phone of [
    "Phone: 2345 6789",
    "Phone: 2345-6789",
    "Mobile Number: 2345-6789",
  ]) {
    const [first, next] = educationEntries("- " + phone, "  42", "2020 - 2024");
    assert.equal(first.items[0].text, phone);
    assert.equal(next.title, "42");
    assert.equal(next.date, "2020 - 2024");
  }
});

test("indented contact lines stay together before a dated school", () => {
  const address = "Address: 10 Example Street";
  for (const lines of [
    [address, "Unit 4B"],
    [address, "#4B"],
    [address, "Apt: 4B"],
    [address, "Home Address: Unit 4B"],
    ["MSc", "Home Address: 10 Example Street", "Unit 4B"],
    ["Alex Example | (02) 2345", "6789"],
  ]) {
    const [school, next] = educationEntries(
      lines.join("\n  "),
      "Example College",
      "2020 - 2024",
    );
    assert.equal(school.items.length, 1);
    assert.equal(school.items[0].text, lines.join(" "));
    assert.ok(school.items[0].contact);
    assert.equal(next.title, "Example College");
  }
});

test("an organization above a dated title starts the next entry", () => {
  const first = "Example University 2025 - Present";
  for (const [section, organization, title] of [
    ["Work Experience", "Example Systems", "Engineer"],
    ["Education", "Example College", "B.S. in Computing"],
    ["Education", "Example College", "Degree: BS"],
  ]) {
    const [, next] = decomposeResume(
      [section, first, organization, `${title} | 2021 - 2024`].join("\n"),
    ).sections[0].entries;
    assert.equal(next.organization, organization);
    assert.equal(next.title, title);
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
