import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { progressDateRange } from "../../web/progress-dates.js";

test("date ranges allow empty endpoints and include the whole final day", () => {
  assert.deepEqual(progressDateRange("", "").filters, { from: null, to: null });
  const from = new Date(2026, 0, 2).getTime();
  const to = new Date(2026, 0, 3).getTime();
  assert.deepEqual(progressDateRange("2026-01-02", "").filters, {
    from,
    to: null,
  });
  assert.deepEqual(progressDateRange("", "2026-01-02").filters, {
    from: null,
    to,
  });
  assert.deepEqual(progressDateRange("2026-01-02", "2026-01-02").filters, {
    from,
    to,
  });
});

test("date ranges reject malformed dates, calendar overflow and reversed endpoints", () => {
  for (const invalid of [
    "2026-02-29",
    "2026-04-31",
    "2026-13-01",
    "0000-01-01",
    "2026-1-2",
    "no date",
  ]) {
    assert.equal(progressDateRange(invalid, "").invalid, "from");
    assert.equal(progressDateRange("", invalid).invalid, "to");
  }
  assert.equal(progressDateRange("2024-02-29", "2024-02-29").error, "");
  assert.equal(progressDateRange("2026-02-02", "2026-02-01").invalid, "to");
  assert.equal(progressDateRange("", "275761-01-01").invalid, "to");
  assert.equal(progressDateRange("", "275760-09-13").invalid, "to");
  assert.equal(
    new Date(progressDateRange("0042-01-01", "").filters.from).getFullYear(),
    42,
  );
});

for (const [zone, midnight] of [
  ["UTC", "2026-01-02T00:00:00.000Z"],
  ["Asia/Taipei", "2026-01-01T16:00:00.000Z"],
  ["America/New_York", "2026-01-02T05:00:00.000Z"],
]) {
  test(`date filters use local midnight in ${zone}`, () => {
    const dates = new URL("../../web/progress-dates.js", import.meta.url).href;
    const model = new URL("../../web/progress.js", import.meta.url).href;
    execFileSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `
      import assert from "node:assert/strict";
      import { progressDateRange } from ${JSON.stringify(dates)};
      import { buildProgressModel } from ${JSON.stringify(model)};
      const { filters } = progressDateRange("2026-01-02", "2026-01-02");
      assert.equal(new Date(filters.from).toISOString(), ${JSON.stringify(midnight)});
      const times = [filters.from - 1, filters.from, filters.to - 1, filters.to];
      const entries = times.map((at, id) => ({ id: String(id), date: new Date(at).toISOString() }));
      assert.deepEqual(buildProgressModel(entries, filters).attempts.map(row => row.id), ["1", "2"]);
      const account = times.map((at, id) => ({ id: String(id), createdAt: at / 1000, payload: {} }));
      assert.deepEqual(buildProgressModel(account, filters).attempts.map(row => row.id), ["1", "2"]);
    `,
      ],
      { env: { ...process.env, TZ: zone }, stdio: "pipe" },
    );
  });
}

test("date filters follow 23-hour and 25-hour local days across DST", () => {
  const dates = new URL("../../web/progress-dates.js", import.meta.url).href;
  execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
    import assert from "node:assert/strict";
    import { progressDateRange } from ${JSON.stringify(dates)};
    for (const [day, hours] of [["2026-03-08", 23], ["2026-11-01", 25]]) {
      const { filters } = progressDateRange(day, day);
      assert.equal((filters.to - filters.from) / 3600000, hours);
      assert.equal(new Date(filters.to).getHours(), 0);
    }
  `,
    ],
    { env: { ...process.env, TZ: "America/New_York" }, stdio: "pipe" },
  );
});

test("date filters stop at the next local day's start after a skipped midnight", () => {
  const dates = new URL("../../web/progress-dates.js", import.meta.url).href;
  const model = new URL("../../web/progress.js", import.meta.url).href;
  execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
    import assert from "node:assert/strict";
    import { progressDateRange } from ${JSON.stringify(dates)};
    import { buildProgressModel } from ${JSON.stringify(model)};
    for (const [day, start, end] of [
      ["2026-09-05", "2026-09-05T04:00:00Z", "2026-09-06T04:00:00Z"],
      ["2026-09-06", "2026-09-06T04:00:00Z", "2026-09-07T03:00:00Z"],
    ]) {
      const first = Date.parse(start), nextDay = Date.parse(end);
      const times = [first - 1, first, nextDay - 1, nextDay, nextDay + 30 * 60000];
      const device = times.map((at, id) => ({ id: String(id), date: new Date(at).toISOString() }));
      const account = times.map((at, id) => ({ id: String(id), createdAt: at / 1000, payload: {} }));
      for (const from of ["", day]) {
        const range = progressDateRange(from, day);
        assert.equal(range.error, "");
        assert.equal(range.filters.to, nextDay, day + " must end at the next local day's start");
        assert.equal(range.filters.from, from ? first : null);
        for (const history of [device, account])
          assert.deepEqual(buildProgressModel(history, range.filters).attempts.map(row => row.id), from ? ["1", "2"] : ["0", "1", "2"]);
      }
    }
  `,
    ],
    { env: { ...process.env, TZ: "America/Santiago" }, stdio: "pipe" },
  );
});
