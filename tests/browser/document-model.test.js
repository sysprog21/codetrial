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
  const resume = decomposeResume(
    [
      "Education",
      "BSc, Example University 2020 - 2024",
      "Alex Sample | alex.sample@mail.invalid | +1 555 123 4567",
      "Projects",
      "- Reduced build time by 40%. Reach me at alex@example.invalid",
      "- Profile: linkedin.com/in/alex-sample",
      "- Call (02) 2345 6789 for a demo",
      "- Cut cold start from 900 ms to 300 ms.",
    ].join("\n"),
  );
  for (const operation of ["resume_snippets", "doctor"]) {
    const items = documentModelItems({ resume }, operation);
    assert.doesNotMatch(
      JSON.stringify(items),
      /@|linkedin|555|2345/,
      operation,
    );
    assert.ok(items.some(({ text }) => text.includes("900 ms")));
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
