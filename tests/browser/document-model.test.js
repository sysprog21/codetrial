import { assessResume } from "../../web/resume-doctor.js";
import { goldenResume } from "./resume-fixture.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { decomposeResume } from "../../web/resume-document.js";
import { decomposeJd } from "../../web/job-description.js";
import {
  doctorModelOptions,
  documentModelItems,
  documentNotice,
  readDocument,
} from "../../web/document-model.js";
import { readFileSync } from "node:fs";

const document = {
  resume: decomposeResume(
    [
      "Alex Sample",
      "alex@example.invalid",
      "Summary",
      "Engineer focused on reliability and performance.",
      "Technical Skills",
      "Rust, MySQL",
      "Work Experience",
      "Intern | Example Lab | Jan 2025 - Jun 2025",
      "- Reduced latency by 40%.",
      "Projects",
      "Sample Telemetry",
      "- Used build 236 for deployments.",
      "- Rolled out v3 to a test cluster.",
      "ADDITIONAL RECOGNITION",
      "- Community Engineering Prize",
    ].join("\n"),
  ),
};

test("model calls receive only rule-specific items with IDs, kinds, and text", () => {
  const resume = documentModelItems(document, "resume_snippets");
  assert.deepEqual(
    resume.map(({ text }) => text),
    [
      "Reduced latency by 40%.",
      "Used build 236 for deployments.",
      "Rolled out v3 to a test cluster.",
    ],
  );
  const doctor = documentModelItems(document, "doctor");
  assert.deepEqual(
    doctor.map(({ kind, text }) => [kind, text]),
    [
      ["summary", "Engineer focused on reliability and performance."],
      ["work", "Reduced latency by 40%."],
      ["projects", "Used build 236 for deployments."],
      ["projects", "Rolled out v3 to a test cluster."],
      ["unknown", "ADDITIONAL RECOGNITION"],
    ],
  );
  for (const items of [resume, doctor]) {
    assert.ok(
      items.every((item) => Object.keys(item).join(",") === "id,kind,text"),
    );
    assert.doesNotMatch(
      JSON.stringify(items),
      /Alex Sample|example\.invalid|Rust|MySQL|Example Lab|Sample Telemetry/,
    );
  }
  assert.deepEqual(
    documentModelItems(
      {
        items: decomposeJd([
          "Requirements",
          "- Rust and Go",
          "Benefits",
          "- Salary",
        ]),
      },
      "jd_snippets",
    ),
    [{ id: 1, kind: "requirements", text: "Rust and Go" }],
  );
  assert.match(
    documentNotice("anthropic,openai,google"),
    /Anthropic \(Claude\).*OpenAI \(Codex\).*Google \(Gemini\)/,
  );
});

test("doctor errors are reconstructed by entry, one error only if no item has a result", () => {
  const items = documentModelItems(document, "doctor");
  const [work, project, heading] = [items[1].id, items[2].id, items[4].id];
  const reply = {
    classifications: [{ id: heading, kind: "awards" }],
    quantifiedIds: [],
    findings: [
      {
        rule: "achievement",
        tier: "error",
        reason: "no_result",
        wordIndex: null,
        itemIds: [project],
      },
      {
        rule: "wording",
        tier: "error",
        reason: "no_object",
        wordIndex: 0,
        itemIds: [work],
      },
    ],
  };
  const result = doctorModelOptions(reply, items);
  assert.deepEqual(result.findings, [reply.findings[1]]);
  assert.deepEqual([...result.quantified], [[project, false]]);
  assert.equal(documentNotice("anthropic,mistral"), "");
  assert.deepEqual([...result.classifications], [[heading, "awards"]]);
});

test("no model projection contains the golden resume's header or Technical Skills", () => {
  const golden = { resume: decomposeResume(goldenResume) };
  for (const operation of ["resume_snippets", "doctor"]) {
    const items = documentModelItems(golden, operation);
    assert.ok(items.some(({ text }) => text.includes("Reduced p95 latency")));
    assert.doesNotMatch(
      JSON.stringify(items),
      /Alex Sample|alex@example\.invalid|MySQL|GitHub/,
    );
  }
});

test("model silence leaves an ambiguous result unassessed", () => {
  const fixture = {
    resume: decomposeResume("Projects\n- Tried build 236 on a test cluster."),
  };
  const items = documentModelItems(fixture, "doctor");
  const [item] = items;
  const closed = { findings: [], classifications: [], quantifiedIds: [] };
  const assess = (reply) =>
    assessResume(fixture.resume, doctorModelOptions(reply, items));
  assert.equal(assess(closed).uncertainResults, true);
  const confirmed = assess({ ...closed, quantifiedIds: [item.id] });
  assert.equal(confirmed.uncertainResults, false);
  assert.ok(!confirmed.findings.some(({ tier }) => tier === "error"));
  const rejected = assess({
    ...closed,
    findings: [
      {
        rule: "achievement",
        itemIds: [item.id],
        wordIndex: null,
        tier: "error",
        reason: "no_result",
      },
    ],
  });
  assert.equal(rejected.uncertainResults, false);
  assert.ok(rejected.findings.some(({ reason }) => reason === "no_result"));
});

test("unrecognized JD headings stop items before model projection", () => {
  for (const heading of ["About the company", "Compensation", "Our culture:"]) {
    const items = decomposeJd([
      "Requirements",
      "- Rust experience",
      heading,
      "- Private company details",
      "Qualifications",
      "- Go experience",
    ]);
    assert.deepEqual(
      items.map(({ text }) => text),
      ["Rust experience", "Go experience"],
    );
    assert.deepEqual(documentModelItems({ items }, "jd_snippets"), items);
  }
});

test("a wrapped bullet and a grouping label stay in requirements", () => {
  assert.deepEqual(
    decomposeJd([
      "Requirements",
      "- Experience with a public cloud",
      "such as AWS and Azure",
      "Languages:",
      "- Rust or C++",
      "- Built databases",
      "and storage engines.",
      "Compensation",
      "- Private company details",
    ]).map(({ text }) => text),
    [
      "Experience with a public cloud such as AWS and Azure",
      "Rust or C++",
      "Built databases and storage engines.",
    ],
  );
});

test("common requirement headings open requirements", () => {
  for (const heading of [
    "What you\u2019ll bring:",
    "What you'll bring",
    "What we're looking for:",
    "What we look for",
  ]) {
    assert.deepEqual(
      decomposeJd([
        "About the role",
        "- Private details",
        heading,
        "- Rust",
      ]).map(({ text }) => text),
      ["Rust"],
      heading,
    );
  }
});

test("a requirements lead-in retains its bullets", () => {
  assert.deepEqual(
    decomposeJd(["Requirements", "Experience with:", "- Rust", "- Go"]).map(
      ({ text }) => text,
    ),
    ["Experience with:", "Rust", "Go"],
  );
});

test("contact details inside a section never reach a model", () => {
  const visible = [
    "Throughput: 3000-5000 records daily",
    "Throughput | 3000-5000",
    "Payload size (bytes) | 4096-8192",
    "Batch Size | 2048-4096",
    "Monthly Revenue | 3000-5000",
    "Daily Orders | 3000-5000",
    "Web: React | Email: SendGrid | API: Go",
    "Built a site with pages Home | About | Contact",
    "Dashboard | Mobile: 500-1000 downloads",
    "Dashboard | Cell: 500-1000 installs",
    "Revenue (USD) | 3000-5000",
    "Tokens per request | 1024-2048",
    "Web: React | Mobile: React Native | API: Go",
    "Built a responsive dashboard | Mobile: 10k monthly users",
    "Dashboard | Mobile: 3000-5000 monthly users",
    "Dashboard | Mobile: 500-1000 monthly users",
    "Battery | Cell: Lithium ion",
    "2020 2021",
    "Solar Cell: 2020 - 2021",
    "SAT score: 1500/1600",
    "Coursework: CS 4100-4200",
    "Solar Cell: Raised panel efficiency by 3%.",
    "Spam Email: Naive Bayes filter with 98% recall.",
    "Smart Phone: Android app with 10k users.",
    "Customer Contact: Increased retention by 20%.",
    "Keynote Address: Building distributed systems",
    "BSc | Keynote Address: Building distributed systems",
    "2020/2021 Innovation Award: First place",
    "SAT score | 1500/1600",
    "1500/1600 (SAT)",
  ];
  const resume = decomposeResume(
    [
      "Education",
      "BSc, Example University 2020 - 2024",
      "M.S. in Computing",
      "  phone: 555-1234",
      "Alex Sample | alex.sample@mail.invalid | +1 555 123 4567",
      "Projects",
      "- Reduced build time by 40%. Reach me at alex@example.invalid",
      "- Profile: linkedin.com/in/alex-sample",
      "- Call (02) 2345 6789 for a demo",
      "- Alex Sample | 2345 6789",
      "- Alex Sample | 2300-4500",
      "- Alex Sample | Contact | Taipei | 2300-4500",
      "- Alex Sample | Contact | Taipei",
      "  2300-4500",
      "- Contact details below",
      "  2300-4500",
      "- For details contact",
      "  2300-4500",
      "- Emergency contact details",
      "  2345-6789",
      "- Please contact me at",
      "  2345-6789",
      "- BSc | Email: alex@example.invalid",
      "- BSc | Email: alex at example dot invalid",
      "- Contact for details",
      "  Phone\uFF1A 555-1234",
      "- Alex Sample",
      "  2300-4500",
      "- Alex Sample",
      "  Mobile: 555-",
      "  1234",
      "- Office",
      "  Home Address: 12 Oak Lane",
      "- Alex Sample | 2345-6789",
      "- Alex Sample | 2345-6789 weekdays after 6 pm",
      "- Alex Sample | 2345-6789",
      "  weekdays after 6 pm",
      "- Phone | 2345-6789",
      "- \u9673\u5927\u6587 | 2345-6789",
      "- Alex Sample | Taipei | 2345-6789",
      "- Alex Sample | Taipei, Taiwan | 2345-6789",
      "- Sample, Alex | 2345-6789",
      "- BSc | Mobile: 555-1234",
      "  weekdays after 6 pm",
      "- BSc | Cell: 555-1234 weekdays after 6 pm",
      "- BSc | Mobile: 555-1234, ext. 89",
      "- BSc | Cell: 555-1234x89",
      "- Call 2345 6789 for a demo",
      "- Call me 2020 2021",
      "- Home Address: 10 Example Street",
      "- BSc | Home Address: 12 Oak Lane",
      "- Emergency Contact: Alex Sample",
      "- Relevant Technical Skills: Rust",
      "- Office Phone: 555-1234",
      "- Cut cold start from 900 ms to 300 ms.",
      "- Automated import of customer",
      "  contact information",
      "- Expanded the platform to reach",
      "  3000-5000 users",
      "- Increased contact center throughput from",
      "  3000 - 5000",
      "- Increased daily throughput from",
      "  3000 - 5000",
      "- Web: React |",
      "  Mobile: React Native",
      "- Service | Mobile: 500-1000",
      "  monthly users",
      "Awards",
      ...visible.map((line) => "- " + line),
      "- Current Mailing Address: 10 Example Street",
      "- My Mailing Address: 10 Example Street",
      "- My Current Mailing Address: 10 Example Street",
      "- Physical Address: 10 Example Street",
      "- Campus Address: 10 Example Street",
      "- Present Address: 10 Example Street",
      "- Private Address: 10 Example Street",
      "- Apartment: 4B",
      "- Aktuelle Adresse: Hauptstrasse 22",
    ].join("\n"),
  );
  for (const operation of ["resume_snippets", "doctor"]) {
    const items = documentModelItems({ resume }, operation);
    assert.doesNotMatch(
      JSON.stringify(items),
      /@|linkedin|555|2345|Call me|Oak Lane|Example Street|Hauptstrasse|4B|Alex Sample|2300-4500|alex at|Rust/,
      operation,
    );
    assert.ok(items.some(({ text }) => text.includes("900 ms")));
    const texts = items.map(({ text }) => text);
    for (const line of visible) assert.ok(texts.includes(line), line);
    assert.ok(
      texts.includes("Automated import of customer contact information"),
    );
    assert.ok(texts.includes("Increased daily throughput from 3000 - 5000"));
    assert.ok(texts.includes("Expanded the platform to reach 3000-5000 users"));
    assert.ok(
      texts.includes("Increased contact center throughput from 3000 - 5000"),
    );
    assert.ok(texts.includes("Web: React | Mobile: React Native"));
    assert.ok(texts.includes("Service | Mobile: 500-1000 monthly users"));
  }
});

test("an unknown section before the first known one is sent for classification", () => {
  const resume = decomposeResume(
    [
      "Alex Sample",
      "RECOGNITION",
      "- Dean's list",
      "EDUCATION",
      "BSc, Example University 2020 - 2024",
    ].join("\n"),
  );
  assert.deepEqual(
    documentModelItems({ resume }, "doctor")
      .filter(({ kind }) => kind === "unknown")
      .map(({ text }) => text),
    ["RECOGNITION"],
  );
});

test("the notice says a CLI reader comes first and Gemini only on its failure", () => {
  assert.equal(
    documentNotice("google"),
    "Relevant items go to this CodeTrial server for review by Google (Gemini).",
  );
  assert.equal(
    documentNotice("anthropic,google", "Work items"),
    "Work items go to this CodeTrial server for review by Anthropic (Claude) under your own login, then by Google (Gemini) if that review fails.",
  );
  assert.match(
    documentNotice("anthropic,openai,google"),
    /by Anthropic \(Claude\) or OpenAI \(Codex\) under your own login, then by Google \(Gemini\)/,
  );
});

test("common phone formats are excluded from model items", () => {
  for (const phone of [
    "5551234567",
    "555.123.4567",
    "555\u2013123\u20134567",
    "\u2022 Phone: 0912-345-678",
    "\u0660\u0661\u0662-\u0663\u0664\u0665-\u0666\u0667\u0668\u0669",
  ]) {
    const { sections } = decomposeResume(
      `Projects\n${phone.startsWith("\u2022") ? phone : `- Call ${phone}`}`,
    );
    assert.equal(sections[0].entries[0].items.length, 1);
    const resume = { sections };
    assert.deepEqual(documentModelItems({ resume }, "doctor"), []);
    assert.deepEqual(documentModelItems({ resume }, "resume_snippets"), []);
  }
});

test("empty unfamiliar sections remain eligible for classification", () => {
  const resume = {
    sections: [
      { id: 1, kind: "unknown", heading: "CERTIFICATIONS", entries: [] },
    ],
  };
  assert.deepEqual(documentModelItems({ resume }, "doctor"), [
    { id: 1, kind: "unknown", text: "CERTIFICATIONS" },
  ]);
});

test("a refused review says whether to sign in or to sign in with GitHub", async () => {
  const fetch = globalThis.fetch;
  try {
    for (const [status, message] of [
      [401, /^Sign in to use model review/],
      [403, /^Sign in with GitHub to use model review on this server/],
    ]) {
      globalThis.fetch = async () => new Response("", { status });
      await assert.rejects(
        readDocument("doctor", [{ id: 1, kind: "work", text: "x" }], "google"),
        { message },
      );
    }
  } finally {
    globalThis.fetch = fetch;
  }
});

// The server reads its limits from the same fixture, so the browser never
// sends what the server refuses or refuses what the server would read.
test("the browser sends exactly what the server's limits admit", async () => {
  const limits = JSON.parse(
    readFileSync(new URL("../fixtures/document-limits.json", import.meta.url)),
  );
  const fetch = globalThis.fetch;
  let sent = 0;
  globalThis.fetch = async () => {
    sent += 1;
    return new Response("{}", { status: 400 });
  };
  const items = (count, text) =>
    Array.from({ length: count }, (_, index) => ({
      id: index + 1,
      kind: "work",
      text,
    }));
  try {
    for (const [admitted, list] of [
      [true, items(limits.items, "x")],
      [false, items(limits.items + 1, "x")],
      [true, items(1, "x".repeat(limits.itemChars))],
      [false, items(1, "x".repeat(limits.itemChars + 1))],
      [false, items(17, "x".repeat(limits.itemChars))],
    ]) {
      const before = sent;
      await readDocument("doctor", list, "google").catch(() => {});
      assert.equal(sent > before, admitted, `${list.length} items`);
    }
    assert.ok(
      JSON.stringify(items(17, "x".repeat(limits.itemChars))).length >
        limits.bodyBytes,
    );
  } finally {
    globalThis.fetch = fetch;
  }
});
