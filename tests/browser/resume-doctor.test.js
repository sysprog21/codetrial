import { test } from "node:test";
import assert from "node:assert/strict";
import { decomposeResume } from "../../web/resume-document.js";
import { documentModelItems } from "../../web/document-model.js";
import { readFileSync } from "node:fs";
import {
  achievementNumbers,
  assessResume,
  wordTokens,
} from "../../web/resume-doctor.js";
import { hasPortrait } from "../../web/resume-photo.js";
import {
  goldenResume as sample,
  projectPair,
  textItem as at,
} from "./resume-fixture.js";

const today = new Date("2026-07-01");
const report = (value = sample, options = {}) =>
  assessResume(decomposeResume(value), { today, ...options });
const reasons = ({ findings }) => findings.map(({ reason }) => reason).sort();

test("a project subtitle does not orphan its quantified result", () => {
  const result = report([
    at("Projects", 40, 750, 14),
    at("Sample Cache | Storage, Benchmarking", 40, 725),
    at("Sep 2025 - Present", 430, 725),
    at("Open source key-value cache used in a class", 40, 712),
    at("\u2022 Cut median lookup time from 18 ms to 9 ms.", 52, 697),
  ]);
  assert.ok(!reasons(result).includes("no_result"));
});

test("project versions keep the missing-result finding and prose can be reviewed", () => {
  for (const [detail, expected, uncertain] of [
    ["Built with Python 3", ["no_result"], false],
    ["Built with 100% Rust", ["no_result"], false],
    ["Built with 90% Python and 10% C++", ["no_result"], false],
    ["Built with Python 3 and 100% Rust", ["no_result"], false],
    ["Written in 100% safe Rust", ["no_result"], false],
    ["Built with 100% test coverage", [], false],
    ["Built with 50% less RAM than the Java version", [], false],
    ["Built with 100% Rust and cut latency by 40%", [], false],
    ["Built with React 18", ["no_result"], false],
    ["Written in Rust 1.75", ["no_result"], false],
    ["Built with Python 3.12 and SQLite", ["no_result"], false],
    ["Built with React 18 and TypeScript", ["no_result"], false],
    ["Written in Go 1.21 and deployed on AWS", ["no_result"], false],
    ["Built with node 18 and Express", ["no_result"], false],
    ["Built with node 18, express and mongodb", ["no_result"], false],
    ["Written in C++17 using templates", ["no_result"], false],
    ["Built in fall 2024 for a networking class", ["no_result"], false],
    ["Designed for the 2024-2025 school year", ["no_result"], false],
    ["Built with node 18 for a class", ["no_result"], false],
    ["Built with node 18 support for legacy clients", ["no_result"], false],
    ["Built with python 3 scripts", ["no_result"], false],
    ["Built with Node.js 20 and npm 10 workspaces", ["no_result"], false],
    ["Built with Python 3 and pandas 2 dataframes", ["no_result"], false],
    ["Built with Go 1.22, sqlite 3 storage", ["no_result"], false],
    ["Built for the 2024 hackathon", ["no_result"], false],
    ["Built for 2024 hackathon", ["no_result"], false],
    ["Built for 2024 hackathon at MIT", ["no_result"], false],
    ["Built for 2024 users", [], true],
    ["Built for 2024 hackathon participants", [], true],
    ["Built for a 2024 hackathon at MIT", ["no_result"], false],
    ["Built in 2024 using React and Node", ["no_result"], false],
    ["Written in Rust", ["no_result"], false],
    ["Used to cut latency by 40%", [], false],
    ["Used in 2000+ schools", [], true],
    ["Built with React 18 and serves 500 users", [], true],
    ["Used by 500 users at scale", [], true],
  ]) {
    for (const header of ["Sample Cache", "Sample Cache | Storage"]) {
      const result = report([
        at("Projects", 40, 750, 14),
        at(header, 40, 725),
        at("Jan 2023 - Dec 2024", 430, 725),
        at(detail, 40, 712),
        at("\u2022 Refactored the storage engine.", 52, 697),
      ]);
      assert.deepEqual(
        reasons(result).filter((reason) => reason === "no_result"),
        expected,
        detail,
      );
      assert.equal(result.uncertainResults, uncertain, detail);
    }
  }
});

test("seniority excludes a work entry labeled as an internship in its subtitle", () => {
  const assess = (subtitle, size = 10) =>
    report([
      at("Experience", 40, 750, 14),
      at("Full-time Engineer | Acme Corp", 40, 725),
      at("Jan 2023 - Dec 2024", 430, 725),
      at(subtitle, 40, 712, size),
      at("\u2022 Cut median lookup time from 18 ms to 9 ms.", 52, 697),
    ]);
  for (const subtitle of [
    "San Francisco, CA",
    "Taipei, Taiwan",
    "New York, NY, USA",
    "Remote",
    "Hybrid",
    "On-site",
  ]) {
    const result = assess(subtitle);
    assert.equal(result.group, "experienced", subtitle);
    assert.ok(!reasons(result).includes("no_result"), subtitle);
    assert.ok(!reasons(result).includes("missing_date"), subtitle);
  }
  for (const subtitle of [
    "Internship",
    "Summer Internship",
    "Full-time Internship",
    "Part-time Internship",
    "internship",
  ]) {
    const result = assess(subtitle);
    assert.equal(result.group, "early", subtitle);
    assert.ok(!reasons(result).includes("no_result"), subtitle);
    assert.ok(!reasons(result).includes("missing_date"), subtitle);
  }
  for (const size of [10, 8]) {
    for (const line of [
      "Ran the internship hiring loop for the platform team",
      "Led the summer internship",
      "Led summer internship",
      "Managed summer internship",
    ]) {
      assert.equal(
        assess(line, size).group,
        "experienced",
        `${line} (${size} pt)`,
      );
    }
  }
  assert.equal(
    assess("Hired two part-time contractors", 8).group,
    "experienced",
  );
});

test("a separated work label does not alter a dated job or its seniority", () => {
  const date = "Jan 2023 - Dec 2024";
  const title = "Full-time Engineer | Acme Corp";
  const bullet = "- Reduced latency by 30%.";
  for (const [label, group] of [
    ["Summer Internship", "experienced"],
    ["Taipei, Taiwan", null],
    ["Remote", null],
  ]) {
    for (const source of [
      ["Experience", title + " | " + date, label, "", bullet].join("\n"),
      [
        at("Experience", 40, 750, 14),
        at(title, 40, 725),
        at(date, 430, 725),
        at(label, 40, 712),
        at(bullet, 52, 600),
      ],
    ]) {
      const document = decomposeResume(source);
      const { entries } = document.sections[0];
      assert.deepEqual(
        entries.map(({ title, organization, items }) => [
          title,
          organization,
          items.map(({ text }) => text),
        ]),
        [
          ["Full-time Engineer", "Acme Corp", []],
          [label, "", ["Reduced latency by 30%."]],
        ],
        label,
      );
      assert.equal(assessResume(document, { today }).group, group, label);
    }
  }
});

test("long project subtitles with numeric technology labels are parsed in linear time", () => {
  for (const detail of [
    "Built with " + "1".repeat(64000) + " GPU",
    "Built with " + "a 1 and ".repeat(8000) + "b 2 storage",
  ]) {
    const started = performance.now();
    const { entries } = decomposeResume([
      at("Projects", 40, 750, 14),
      at("Sample Cache", 40, 725),
      at("Jan 2023 - Dec 2024", 430, 725),
      at(detail, 40, 712),
      at("- Refactored the storage engine.", 52, 697),
    ]).sections[0];
    assert.ok(performance.now() - started < 3000);
    assert.equal(entries[0].organization, detail);
  }
});

test("a long work location with accented letters is parsed in linear time", () => {
  const location = "aé".repeat(32000) + ", Taiwan";
  const started = performance.now();
  const { entries } = decomposeResume([
    at("Experience", 40, 750, 14),
    at("Engineer | Acme Corp", 40, 725),
    at("Jan 2023 - Dec 2024", 430, 725),
    at(location, 40, 712),
    at("- Reduced latency by 30%.", 52, 697),
  ]).sections[0];
  assert.ok(performance.now() - started < 3000);
  assert.equal(entries[0].organization, "Acme Corp | " + location);
});

test("a larger project header owns its following prose result", () => {
  const document = decomposeResume([
    at("Projects", 40, 750, 14),
    at("Alpha Service", 40, 725),
    at("Oct 2025 - Nov 2025", 430, 725),
    at("- Built a feature.", 40, 707),
    at("Beta v2", 40, 689, 14),
    at("2022", 330, 689),
    at("Reduced latency to 15 ms.", 40, 671),
  ]);
  const { entries } = document.sections[0];
  assert.deepEqual(
    entries.map(({ title, items }) => [title, items.map(({ text }) => text)]),
    [
      ["Alpha Service", ["Built a feature."]],
      ["Beta v2 2022", ["Reduced latency to 15 ms."]],
    ],
  );
  assert.deepEqual(
    assessResume(document, { today })
      .findings.filter(({ reason }) => reason === "no_result")
      .map(({ itemIds }) => itemIds),
    [[entries[0].items[0].id]],
  );
});

for (const label of ["2026", "Spring 2026", "Present"]) {
  for (const gap of [5, 16, 17]) {
    test(`split project title retains its result with ${gap} pt before ${label}`, () => {
      const document = decomposeResume([
        at("Projects", 40, 750, 14),
        at("Alpha Service", 40, 725),
        at("Oct 2025 - Nov 2025", 430, 725),
        at("- Built a feature.", 40, 707),
        at("Beta", 40, 689, 10, 40),
        at("Service", 100, 689, 10, 40),
        at(label, 140 + gap, 689),
        at("- Reduced latency to 15 ms.", 40, 671),
      ]);
      const { entries } = document.sections[0];
      assert.deepEqual(
        entries.map(({ title, items }) => [
          title,
          items.map(({ text }) => text),
        ]),
        [
          ["Alpha Service", ["Built a feature."]],
          [`Beta Service ${label}`, ["Reduced latency to 15 ms."]],
        ],
      );
      assert.deepEqual(
        assessResume(document, { today })
          .findings.filter(({ reason }) => reason === "no_result")
          .map(({ itemIds }) => itemIds),
        [[entries[0].items[0].id]],
      );
    });
  }
}

for (const [alphaDate, betaDate] of [
  ["Oct 2025 - Nov 2025", "Spring 2026"],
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
    test(`a result in the next project does not hide a missing result, ${alphaDate}, date x ${dateX}, split title ${splitTitle}`, () => {
      const document = decomposeResume(
        projectPair(betaDate, dateX, {
          splitTitle,
          alphaDate,
          compact: alphaDate !== "Oct 2025 - Nov 2025",
        }),
      );
      const alpha = document.sections[0].entries[0].items.find(
        ({ text }) => text === "Built a feature.",
      );
      assert.ok(alpha);
      const { findings } = assessResume(document, { today });
      assert.deepEqual(
        findings
          .filter(({ reason }) => reason === "no_result")
          .map(({ itemIds }) => itemIds),
        [[alpha.id]],
      );
    });
  }
}
test("a one-run title with a separate adjacent year keeps its result ownership", () => {
  const document = decomposeResume([
    at("Projects", 40, 750, 14),
    at("Alpha Service", 40, 725, 10, 100),
    at("2025", 160, 725, 10, 20),
    at("- Built a feature.", 40, 707),
    at("Search Indexer Rewrite", 40, 689, 10, 140),
    at("2026", 200, 689, 10, 20),
    at("- Reduced latency to 15 ms.", 40, 671),
  ]);
  const entries = document.sections[0].entries;
  assert.deepEqual(
    entries.map(({ title, items }) => [title, items.map(({ text }) => text)]),
    [
      ["Alpha Service 2025", ["Built a feature."]],
      ["Search Indexer Rewrite 2026", ["Reduced latency to 15 ms."]],
    ],
  );
  const { findings } = assessResume(document, { today });
  assert.deepEqual(
    findings
      .filter(({ reason }) => reason === "no_result")
      .map(({ itemIds }) => itemIds),
    [[entries[0].items[0].id]],
  );
});

for (const label of ["2026", "Spring 2026", "Present"]) {
  for (const title of [
    "Beta Service v2",
    "Beta Service (Rust)",
    "Beta Node.js",
  ]) {
    test(`larger title ${title} with ${label} preserves its result ownership`, () => {
      const document = decomposeResume([
        at("Projects", 40, 750, 14),
        at("Alpha Service v1", 40, 725, 12),
        at("- Built a feature.", 40, 707),
        at("- Maintained documentation.", 40, 689),
        at(title, 40, 671, 12),
        at(label, 500, 671),
        at("- Reduced latency to 15 ms.", 40, 653),
      ]);
      const entries = document.sections[0].entries;
      assert.deepEqual(
        entries.map(({ title, items }) => [
          title,
          items.map(({ text }) => text),
        ]),
        [
          [
            "Alpha Service v1",
            ["Built a feature.", "Maintained documentation."],
          ],
          [`${title} ${label}`, ["Reduced latency to 15 ms."]],
        ],
      );
      assert.deepEqual(
        assessResume(document, { today })
          .findings.filter(({ reason }) => reason === "no_result")
          .map(({ itemIds }) => itemIds),
        [entries[0].items.map(({ id }) => id)],
      );
    });
  }
}

for (const [alphaDate, betaDate, splitYear = false] of [
  ["Oct 2025 - Nov 2025", "2026"],
  ["2025", "2026"],
  ["2025", "2026", true],
  ["Present", "Spring 2026"],
  ["Mar 2025", "Jan 2026"],
]) {
  test(`the first ${alphaDate}, split year ${splitYear}, retains its date column when joined to its title`, () => {
    for (const width of [365, 385]) {
      const title =
        "Alpha Distributed Storage Monitoring and Observability Service";
      const document = decomposeResume([
        at("Projects", 40, 750, 14),
        at(title, 40, 725, 10, width),
        ...(alphaDate === "Mar 2025"
          ? [at("Mar", 430, 725, 10, 15), at("2025", 450, 725, 10, 20)]
          : splitYear
            ? [at("20", 430, 725, 10, 10), at("25", 440, 725, 10, 10)]
            : [at(alphaDate, 430, 725, 10, 130)]),
        at("- Built a feature.", 40, 707),
        at("Beta Service", 40, 689, 10, 140),
        at(betaDate, 430, 689, 10, 60),
        at("- Reduced latency to 15 ms.", 40, 671),
      ]);
      const entries = document.sections[0].entries;
      const range = alphaDate.includes(" - ");
      assert.deepEqual(
        entries.map(({ title, date, items }) => [
          title,
          date,
          items.map(({ text }) => text),
        ]),
        [
          [
            range ? title : `${title} ${alphaDate}`,
            range ? alphaDate : "",
            ["Built a feature."],
          ],
          [`Beta Service ${betaDate}`, "", ["Reduced latency to 15 ms."]],
        ],
      );
      assert.deepEqual(
        assessResume(document, { today })
          .findings.filter(({ reason }) => reason === "no_result")
          .map(({ itemIds }) => itemIds),
        [[entries[0].items[0].id]],
      );
    }
  });
}

// Full-time work entries in the order given, each with one quantified bullet.
const work = (...dates) =>
  report(
    `Experience\n${dates
      .map(
        (date, index) =>
          `Full-time Engineer | Example ${index} | ${date}\n- Cut cost by 9%.`,
      )
      .join("\n")}`,
  );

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
  assert.deepEqual(reasons(report(full)), ["first_person", "order"]);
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
  assert.equal(fullTime("Jan 2024 - Present").group, "experienced");
  assert.equal(fullTime("Jan 2025 - heute").group, "early");
});

test("a measurement can have the same digits as a calendar year", () => {
  for (const [text, missing] of [
    ["Stored each record in 2048 bytes.", false],
    ["Stored each record in 2048 Bytes.", false],
    ["Stored each record in 4096 bytes.", false],
    ["Generated a report in 2000 ms.", false],
    ["Generated a report in 2000ms.", false],
    ["Handled a request in 2000 us.", false],
    ["Handled a request in 2000 \u00b5s.", false],
    ["Handled a request in 2000 \u03bcs.", false],
    ["Finished the batch in 2048 sec.", false],
    ["Reduced runtime from 2048 to 1900 SECONDS.", false],
    ["Shipped a 2 minute demo.", false],
    ["Shipped a 2-minute demo.", false],
    ["Stored the index in 2048 KB.", false],
    ["Stored the index in 2048 kb.", false],
    ["Reduced memory from 2048 to 1900 MB.", false],
    ["Reduced memory from 2048 to 1900 mb.", false],
    ["Finished the batch in 2048 s.", false],
    ["Ran the timer in 2048-s intervals.", false],
    ["Ran the timer in 2048\u2010s intervals.", false],
    ["Ran the timer in 2048\u2011s intervals.", false],
    ["Reduced runtime from 2000 to 1900 ms.", false],
    ["Split files in 2048-byte blocks.", false],
    ["Split files in 2048\u2010byte blocks.", false],
    ["Split files in 2048\u2011byte blocks.", false],
    ["Split files in 4096-byte blocks.", false],
    ["Raised throughput from 1900 to 2000 requests/s.", false],
    ["Maintained the tool from 2019 to 2021.", true],
    ["Launched the project in 2024.", true],
    ["Launched in 2024 on Linux.", true],
    ["In 2024 daytime traffic peaked.", true],
    ["Launched in 2024 US beta for students.", true],
    ["Led from 2019 to 2021 US payroll migration.", true],
    ["In 2024 SEC filings covered the project.", true],
    ["Since 2024 MS students have maintained the tool.", true],
    ["In 2024 S Corp clients used the tool.", true],
    ["In 2024 X launched our integration.", true],
    ["Launched in 2024 weeks before the deadline.", true],
    ["Launched in 2024 months before the deadline.", true],
    ["Launched in 2024 years before the deadline.", true],
  ]) {
    assert.equal(achievementNumbers(text).clear, !missing, text);
    const result = report(`Projects\nLog Index\n- ${text}`);
    assert.equal(reasons(result).includes("no_result"), missing, text);
    assert.equal(result.uncertainResults, false, text);
  }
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

test("contact details are not judged as wording", () => {
  const result = report(
    "Alex Example\nCONTACT\nme@example.com\nlinkedin.com/in/alex\n\nExperience\nEngineer, Example Works 2020 - 2023\n- Reduced p95 latency from 18 ms to 9 ms.",
  );
  assert.deepEqual(reasons(result), ["missing_summary"]);
});

test("a telephone number in an entry is neither a result nor left for a model", () => {
  const result = report(
    "Experience\nEngineer, Example Works 2020 - 2023\n- Maintained the ingestion service.\n- Reach me at +1 555 123 4567",
  );
  assert.equal(result.uncertainResults, false);
  assert.deepEqual(reasons(result), ["missing_summary", "no_result"]);
});

test("a numeric date range in a bullet is not a telephone number", () => {
  const source =
    "Experience\nIntern | Example Systems | Jan 2025 - Jun 2025\n- Cut latency by 40% (01/2025 - 06/2025).\n- Shipped releases in 2019-2021, 2022-2024 and 2025.\n- Halved cost by 2019.05 - 2021.03.";
  assert.deepEqual(reasons(report(source)), ["missing_summary"]);
  assert.equal(
    documentModelItems({ resume: decomposeResume(source) }, "doctor").length,
    3,
  );
});

test("an address or a number holding date-like digits stays contact", () => {
  const resume = decomposeResume(
    "Experience\nIntern | Example Systems | Jan 2025 - Jun 2025\n- Cut latency by 40%.\n- jane.doe.12.2019@example.com\n- Tel (02) 2019-2021",
  );
  assert.doesNotMatch(
    JSON.stringify(documentModelItems({ resume }, "doctor")),
    /jane|Tel/u,
  );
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

test("a model cannot turn a locally clear result into an error", () => {
  const resume = decomposeResume(sample);
  const ids = resume.sections
    .filter(({ kind }) => kind === "work" || kind === "projects")
    .flatMap(({ entries }) => entries.flatMap(({ items }) => items))
    .map(({ id }) => id);
  const quantified = new Map(ids.map((id) => [id, false]));
  assert.deepEqual(reasons(assessResume(resume, { today, quantified })), [
    "first_person",
  ]);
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

test("a contact section or a title below the email is page header", () => {
  for (const header of [
    "CONTACT\nSan Francisco, CA",
    "alex@example.invalid\nSENIOR SOFTWARE ENGINEER",
  ]) {
    const resume = decomposeResume(
      sample.replace("alex@example.invalid\n", `${header}\n`),
    );
    assert.equal(assessResume(resume, { today }).assessOrder, true, header);
    assert.doesNotMatch(
      JSON.stringify(documentModelItems({ resume }, "doctor")),
      /CONTACT|SENIOR|San Francisco/u,
    );
  }
});

test("a letter-spaced unknown heading withholds the order assessment", () => {
  const resume = decomposeResume(
    sample.replace("Awards\n", "R E C O G N I T I O N\n"),
  );
  assert.equal(assessResume(resume, { today }).assessOrder, false);
});

test("the doctor judges American English words only", () => {
  const result = report(
    "Experience\nPraktikant, Example Works 2024 - 2025\n- Ich habe die Datenbank betreut.\n- Merged 12 patches across 3 projects.",
  );
  assert.equal(
    result.findings.some(({ reason }) => reason === "first_person"),
    false,
  );
});

test("a 64 KiB line of number fragments is judged in linear time", () => {
  // Each pattern starts a number chain only where a number starts; started
  // at every digit of "1,1,1..." it took tens of seconds on this line.
  const started = performance.now();
  report(
    `Experience\nEngineer, Example Works 2020 - 2023\n- ${"1,".repeat(16_000)} ${"from 1 ".repeat(4_000)}`,
  );
  assert.ok(performance.now() - started < 3_000);
});

test("word tokens agree with the server's word count", () => {
  const cases = JSON.parse(
    readFileSync(new URL("../fixtures/word-count.json", import.meta.url)),
  );
  assert.ok(cases.length >= 8);
  for (const [text, words] of cases) {
    assert.equal(wordTokens(text).length, words, text);
  }
});

test("dates follow American resume practice for current roles and degrees", () => {
  // A current role first, a shorter past role inside it below.
  assert.deepEqual(reasons(work("Jan 2022 - Present", "Sep 2022 - May 2023")), [
    "missing_summary",
  ]);
  assert.ok(
    reasons(work("Sep 2022 - May 2023", "Jan 2022 - Present")).includes(
      "newest_first",
    ),
  );
  // Two current roles: the later start first.
  assert.ok(
    reasons(work("Jan 2022 - Present", "Mar 2024 - Present")).includes(
      "newest_first",
    ),
  );
  assert.equal(work("2026 - Present").group, "early");
  const degree = report(
    "Education\nBSc in Computer Science | Example University | Sep 2023 - May 2027",
  );
  assert.equal(reasons(degree).includes("invalid_range"), false);
});

test("a range may name its year once or sit in parentheses", () => {
  assert.deepEqual(reasons(work("Jun - Aug 2024")), ["missing_summary"]);
  assert.deepEqual(reasons(work("(Jan 2025 - Jun 2025)", "Jun - Aug 2024")), [
    "missing_summary",
  ]);
  assert.ok(
    reasons(work("Jun - Aug 2024", "(Jan 2025 - Jun 2025)")).includes(
      "newest_first",
    ),
  );
});

test("a duration, a level and a course numeral are not first person", () => {
  const result = report(
    "Experience\nSoftware Engineer I | Example Works | 2020 - 2023\n- Cut p99 latency to 200 us.\n- Completed Algorithms I, II and III.\n- Algorithms I: 40 students, 4 sections.",
  );
  assert.deepEqual(reasons(result), ["missing_summary"]);
  assert.ok(
    reasons(
      report(
        "Experience\nEngineer | Example Works | 2020 - 2023\n- At Google I cut p99 latency to 200 us.",
      ),
    ).includes("first_person"),
  );
});

test("a Roman numeral range is not first person", () => {
  for (const bullet of [
    "Built a single-stage YOLO11s-pose pipeline to detect 8 hip landmarks, compute Acetabular Index angles, and classify IHDI grades (I\u2013IV).",
    "Classified IHDI grades (I -IV) and stages (I - III).",
    "Classified IHDI grades (I\u2014IV).",
    "Classified IHDI grades I to IV.",
    "Classified stages I and II.",
    "Classified grades I, II and III.",
    "Classified stages I,II and III.",
  ]) {
    const clean = report(
      `Experience\nEngineer | Example Works | 2020 - 2023\n- ${bullet}`,
    );
    assert.ok(!reasons(clean).includes("first_person"), bullet);
  }

  for (const bullet of [
    "I classified IHDI grades (I\u2013IV).",
    "I classified grades I to IV.",
    "I and X-ray technicians improved image quality.",
    "I - V-model testing improved defect detection.",
    "I and X's team shipped it.",
    "I and X.com engineers built the API.",
    "I, X and Y shipped it.",
    "I and IV nurses trained staff.",
    "I built the tool.",
  ]) {
    const mixed = report(
      `Experience\nEngineer | Example Works | 2020 - 2023\n- ${bullet}`,
    );
    assert.deepEqual(
      mixed.findings
        .filter(({ reason }) => reason === "first_person")
        .map(({ wordIndex }) => wordIndex),
      [0],
      bullet,
    );
  }
});
