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

test("dated work and project entries keep their subtitles", () => {
  for (const [section, title, organization, subtitle] of [
    [
      "Projects",
      "Sample Cache",
      "Storage, Benchmarking",
      "Open source cache used in a class",
    ],
    [
      "Projects",
      "Sample Cache",
      "Storage",
      "Built for a distributed systems class",
    ],
    [
      "Projects",
      "Sample Cache",
      "Storage",
      "Built with Rust, designed for embedded systems",
    ],
    ["Experience", "Engineer", "Acme Corp", "San Francisco, CA"],
    ["Experience", "Engineer", "Acme Corp", "Denver, CO"],
    ["Experience", "Engineer", "Acme Corp", "Taipei, Taiwan"],
    ["Experience", "Engineer", "Acme Corp", "Xi\u2019an, China"],
    ["Experience", "Engineer", "Acme Corp", "New York, NY, USA"],
    ["Experience", "Engineer", "Acme Corp", "New York - NY, USA"],
    ["Experience", "Engineer", "Acme Corp", "Lead, South Dakota"],
    ["Experience", "Engineer", "Acme Corp", "Stuttgart, Baden-Württemberg"],
    ["Experience", "Engineer", "Acme Corp", "Newcastle, Tyne and Wear"],
    ["Experience", "Engineer", "Acme Corp", "London, United Kingdom"],
    ["Experience", "Engineer", "Acme Corp", "Engineering Internship"],
    ["Experience", "Engineer", "Acme Corp", "Software Engineering Internship"],
    ["Experience", "Engineer", "Acme Corp", "Summer 2025 Internship"],
    ["Experience", "Engineer", "Acme Corp", "Remote"],
    ["Experience", "Engineer", "Acme Corp", "Hybrid"],
    ["Experience", "Engineer", "Acme Corp", "On-site"],
  ]) {
    const date = "Sep 2025 - Present";
    const { entries } = decomposeResume([
      at(section, 40, 750, 14),
      at(`${title} | ${organization}`, 40, 725),
      at(date, 430, 725),
      at(subtitle, 40, 712),
      at("\u2022 Cut median lookup time from 18 ms to 9 ms.", 52, 697),
      at("Second entry", 40, 679),
      at("\u2022 Reduced memory use by 20%.", 52, 665),
    ]).sections[0];
    assert.deepEqual(
      entries.map(({ title: name, organization: org, date: range, items }) => [
        name,
        org,
        range,
        items.map(({ text }) => text),
      ]),
      [
        [
          title,
          `${organization} | ${subtitle}`,
          date,
          ["Cut median lookup time from 18 ms to 9 ms."],
        ],
        ["Second entry", "", "", ["Reduced memory use by 20%."]],
      ],
    );
  }
});

test("a sentence under a dated project header stays in the items", () => {
  const { entries } = decomposeResume([
    at("Projects", 40, 750, 14),
    at("Sample Cache | Storage", 40, 725),
    at("Sep 2025 - Present", 430, 725),
    at("Open source cache used in a class.", 40, 712),
    at("\u2022 Reduced memory use by 20%.", 52, 697),
  ]).sections[0];
  assert.equal(entries.length, 1);
  assert.equal(entries[0].organization, "Storage");
  assert.deepEqual(
    entries[0].items.map(({ text }) => text),
    ["Open source cache used in a class.", "Reduced memory use by 20%."],
  );
});

test("a quantified project prose line stays in the items", () => {
  for (const organization of ["Storage", ""]) {
    const header = organization
      ? `Sample Cache | ${organization}`
      : "Sample Cache";
    for (const result of [
      "Used to cut latency by 40%",
      "Built with 100% Rust and cut latency by 40%",
      "Built with 100% Rust, serving 500 users",
      "Built with 50% less RAM than the Java version",
      "Used to cut latency by 40% CPU-side",
      "Used in 2000+ schools",
      "Used in 1,500 schools",
      "Built with React 18 and serves 500 users",
      "Built with Python 3, serving 500 users",
      "Used by 500 daily users in production",
      "Used by 500 customers",
      "Used by 500 users at scale",
      "Used by 500+ users",
      "Used by 10k users in production",
      "Used by 2.5M users in production",
      "Used by 500 in-house users",
      "Built for 2 clients",
      "Built with node 18 support for 500 users",
      "Built with Node.js 20 and npm 10 workspaces for 500 users",
      "Built for 2000 users",
      "Built for 2024 users",
      "Built for 2024 hackathon participants",
      "Built in 2024 for 500 users",
      "Used by 300 NTU students",
      "Used by over 500 Stanford students",
      "Used by 500 GitHub users",
    ]) {
      const { entries } = decomposeResume([
        at("Projects", 40, 750, 14),
        at(header, 40, 725),
        at("Sep 2025 - Present", 430, 725),
        at(result, 40, 712),
        at("\u2022 Refactored the storage engine.", 52, 697),
      ]).sections[0];
      assert.equal(entries.length, 1, `${header}: ${result}`);
      assert.equal(
        entries[0].organization,
        organization,
        `${header}: ${result}`,
      );
      assert.deepEqual(
        entries[0].items.map(({ text }) => text),
        [result, "Refactored the storage engine."],
      );
    }
  }
  for (const subtitle of [
    "Built with Python 3",
    "Built with 100% Rust",
    "Built with 90% Python and 10% C++",
    "Built with Python 3 and 100% Rust",
    "Written in 100% safe Rust",
    "Built with React 18",
    "Written in Rust 1.75",
    "Built with Python 3.12 and SQLite",
    "Built with React 18 and TypeScript",
    "Written in Go 1.21 and deployed on AWS",
    "Built with node 18 and Express",
    "Built in fall 2024 for a networking class",
    "Built with node 18 for a class",
    "Built with Python 3 for a distributed systems class",
    "Built with node 18 support for legacy clients",
    "Built with python 3 scripts",
    "Built with Node.js 20 and npm 10 workspaces",
    "Built with Python 3 and pandas 2 dataframes",
    "Built with Go 1.22, sqlite 3 storage",
    "Built for the 2024 hackathon",
    "Built for 2024 hackathon",
    "Built for 2024 hackathon at MIT",
    "Built for a 2024 hackathon at MIT",
    "Built in 2024 using React and Node",
    "Designed for the 2024-2025 school year",
    "Written in C++17 using templates",
    "Built with node 18, express and mongodb",
    "Built with React, Node.js",
    "Written in Rust",
  ]) {
    for (const tags of ["", "Storage"]) {
      const header = tags ? "Sample Cache | " + tags : "Sample Cache";
      const { entries } = decomposeResume([
        at("Projects", 40, 750, 14),
        at(header, 40, 725),
        at("Sep 2025 - Present", 430, 725),
        at(subtitle, 40, 712),
        at("\u2022 Refactored the storage engine.", 52, 697),
      ]).sections[0];
      assert.equal(entries.length, 1, subtitle);
      assert.equal(
        entries[0].organization,
        [tags, subtitle].filter(Boolean).join(" | "),
      );
      assert.deepEqual(
        entries[0].items.map(({ text }) => text),
        ["Refactored the storage engine."],
      );
    }
  }
  const separated = decomposeResume([
    at("Projects", 40, 750, 14),
    at("Sample Cache | Storage", 40, 725),
    at("\u2022 Reduced latency by 30%.", 52, 710),
    at("Discord bot built with Python 3", 40, 692),
    at("\u2022 Added keyboard shortcuts.", 52, 677),
  ]).sections[0].entries;
  assert.deepEqual(
    separated.map(({ title, items }) => [title, items.map(({ text }) => text)]),
    [
      ["Sample Cache", ["Reduced latency by 30%."]],
      ["Discord bot built with Python 3", ["Added keyboard shortcuts."]],
    ],
  );
});

test("a smaller project subtitle can accompany existing tags", () => {
  const { entries } = decomposeResume([
    at("Projects", 40, 750, 14),
    at("Sample Cache | Storage", 40, 725),
    at("Sep 2025 - Present", 430, 725),
    at("Course project", 40, 712, 8),
    at("- Cut lookup time by 30%.", 52, 697),
  ]).sections[0];
  assert.equal(entries.length, 1);
  assert.equal(entries[0].organization, "Storage | Course project");
  assert.deepEqual(
    entries[0].items.map(({ text }) => text),
    ["Cut lookup time by 30%."],
  );
});

test("a separate date line does not set the project subtitle size threshold", () => {
  const { entries } = decomposeResume([
    at("Projects", 40, 750, 14),
    at("Sample Cache | Storage", 40, 725, 11),
    at("Sep 2025 - Present", 40, 711, 9),
    at("Course project", 40, 697, 9),
    at("- Cut lookup time by 30%.", 52, 683, 9),
  ]).sections[0];
  assert.equal(entries.length, 1);
  assert.equal(entries[0].organization, "Storage | Course project");
  assert.equal(entries[0].date, "Sep 2025 - Present");
  assert.deepEqual(
    entries[0].items.map(({ text }) => text),
    ["Cut lookup time by 30%."],
  );
});

test("a smaller project row with its own tags stays separate", () => {
  const { entries } = decomposeResume([
    at("Projects", 40, 750, 14),
    at("Warehouse Forecasting | Python", 40, 725, 12),
    at("Sep 2025 - Present", 430, 725, 12),
    at("Invoice Reconciler | Go", 40, 712, 10),
    at("\u2022 Cut reconciliation time by 60%.", 52, 697, 10),
  ]).sections[0];
  assert.deepEqual(
    entries.map(({ title, organization, date, items }) => [
      title,
      organization,
      date,
      items.map(({ text }) => text),
    ]),
    [
      ["Warehouse Forecasting", "Python", "Sep 2025 - Present", []],
      ["Invoice Reconciler", "Go", "", ["Cut reconciliation time by 60%."]],
    ],
  );
});

for (const [section, first, organization, cases] of [
  ["Experience", "Engineer", "Acme Corp", [["Senior Engineer", 10]]],
  [
    "Projects",
    "Sample Cache",
    "Storage",
    [
      ["Local cache benchmark", 10],
      ["Chat App Built With React Native", 10],
      ["Chat App Built With React Native", 8],
      ["Discord bot built with Python 3", 10],
      ["Discord bot built with Python 3", 8],
      ["Discord bot built with Rust", 10],
      ["Discord bot built with Rust", 8],
      ["Indexer Written In Rust", 8],
      ["Dashboard Designed For Desktop", 8],
      ["Cut costs by 40%", 8],
    ],
  ],
]) {
  test(`an undated ${section} entry keeps its bullet after an empty dated entry`, () => {
    const date = "Sep 2025 - Present";
    const result = "Cut lookup time by 30%.";
    for (const [second, size] of cases) {
      const { entries } = decomposeResume([
        at(section, 40, 750, 14),
        at(`${first} | ${organization}`, 40, 725),
        at(date, 430, 725),
        at(second, 40, 712, size),
        at(`- ${result}`, 52, 697),
      ]).sections[0];
      assert.deepEqual(
        entries.map(({ title, organization: org, date: range, items }) => [
          title,
          org,
          range,
          items.map(({ text }) => text),
        ]),
        [
          [first, organization, date, []],
          [second, "", "", [result]],
        ],
        `${second} (${size} pt)`,
      );
    }
  });
}

test("an undated work role title with a cue word stays separate", () => {
  const date = "Jan 2023 - Dec 2024";
  const result = "Cut median lookup time from 18 ms to 9 ms.";
  for (const [title, expectedTitle, expectedOrg, size, y = 712] of [
    ["Software Engineer Intern", "Software Engineer Intern", "", 10],
    ["Research Intern", "Research Intern", "", 10],
    ["Intern, Platform", "Intern, Platform", "", 10],
    ["Senior Engineer", "Senior Engineer", "", 8],
    ["Engineering Lead", "Engineering Lead", "", 8],
    ["Backend Lead", "Backend Lead", "", 8],
    ["Head of Engineering", "Head of Engineering", "", 8],
    ["Software Engineer, Platform", "Software Engineer, Platform", "", 10],
    [
      "Teaching Assistant, Algorithms",
      "Teaching Assistant, Algorithms",
      "",
      10,
    ],
    ["Sales at Acme, Inc", "Sales", "Acme, Inc", 10],
    ["Sales At Acme, Inc", "Sales", "Acme, Inc", 10],
    ["Sales Associate - Target, Inc", "Sales Associate", "Target, Inc", 10],
    ["Barista, Acme Ltd", "Barista, Acme Ltd", "", 10],
    ["Barista, Acme Ltd", "Barista, Acme Ltd", "", 8],
    ["Barista, Acme Ltd, London", "Barista, Acme Ltd, London", "", 10],
    ["Barista, Acme Co", "Barista, Acme Co", "", 10],
    ["Product Owner", "Product Owner", "", 8],
    ["Cut costs by 40%", "Cut costs by 40%", "", 8],
    ["Summer Internship at Beta Labs", "Summer Internship", "Beta Labs", 10],
    ["Summer Internship, Beta Labs", "Summer Internship, Beta Labs", "", 10],
    ["Summer Internship", "Summer Internship", "", 10, 685],
    ["Taipei, Taiwan", "Taipei, Taiwan", "", 13],
  ]) {
    const { entries } = decomposeResume([
      at("Experience", 40, 750, 14),
      at("Full-time Engineer | Acme Corp", 40, 725),
      at(date, 430, 725),
      at(title, 40, y, size),
      at(`\u2022 ${result}`, 52, y - 15),
    ]).sections[0];
    assert.deepEqual(
      entries.map(({ title: name, organization: org, date: range, items }) => [
        name,
        org,
        range,
        items.map(({ text }) => text),
      ]),
      [
        ["Full-time Engineer", "Acme Corp", date, []],
        [expectedTitle, expectedOrg, "", [result]],
      ],
      `${title} (${size} pt, y ${y})`,
    );
  }
});

test("a three-column dated internship row stays separate after an empty dated job", () => {
  const { entries } = decomposeResume([
    at("Experience", 40, 750, 14),
    at("Full-time Engineer | Acme Corp", 40, 725),
    at("Jan 2023 - Dec 2024", 430, 725),
    at("Summer Internship", 40, 712),
    at("Beta Labs", 250, 712),
    at("Jun 2022 - Aug 2022", 430, 712),
    at("\u2022 Cut median lookup time from 18 ms to 9 ms.", 52, 697),
  ]).sections[0];
  assert.equal(entries.length, 2);
  assert.equal(entries[0].title, "Full-time Engineer");
  assert.equal(entries[0].items.length, 0);
  assert.equal(entries[1].items.length, 1);
});

test("a short project title with a prose verb stays separate", () => {
  const { entries } = decomposeResume([
    at("Projects", 40, 750, 14),
    at("Sample Cache | Storage", 40, 725),
    at("Jan 2023 - Dec 2024", 430, 725),
    at("Compiler written in Rust", 40, 712),
    at("\u2022 Cut median lookup time from 18 ms to 9 ms.", 52, 697),
  ]).sections[0];
  assert.deepEqual(
    entries.map(({ title, organization, items }) => [
      title,
      organization,
      items.map(({ text }) => text),
    ]),
    [
      ["Sample Cache", "Storage", []],
      [
        "Compiler written in Rust",
        "",
        ["Cut median lookup time from 18 ms to 9 ms."],
      ],
    ],
  );
});

test("education and blank-line guards keep cue lines out of metadata", () => {
  const education = decomposeResume([
    at("Education", 40, 750, 14),
    at("B.S. Computer Science | MIT", 40, 725),
    at("2018 - 2022", 430, 725),
    at("Minor in Mathematics", 40, 712, 8),
    at("\u2022 Teaching assistant", 52, 697),
  ]).sections[0].entries;
  assert.equal(education.length, 1);
  assert.equal(education[0].organization, "MIT");
  assert.deepEqual(
    education[0].items.map(({ text }) => text),
    ["Minor in Mathematics", "Teaching assistant"],
  );

  const blank = decomposeResume(
    "Experience\nFull-time Engineer | Acme Corp | Jan 2023 - Dec 2024\n\nTaipei, Taiwan\n- Cut median lookup time from 18 ms to 9 ms.",
  ).sections[0].entries;
  assert.deepEqual(
    blank.map(({ title, organization, date, items }) => [
      title,
      organization,
      date,
      items.map(({ text }) => text),
    ]),
    [
      ["Full-time Engineer", "Acme Corp", "Jan 2023 - Dec 2024", []],
      [
        "Taipei, Taiwan",
        "",
        "",
        ["Cut median lookup time from 18 ms to 9 ms."],
      ],
    ],
  );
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
