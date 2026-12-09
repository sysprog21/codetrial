import assert from "node:assert/strict";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { checkAnswer } from "../../web/lib.js";
import { judges } from "./compiler-explorer-fixture.js";
import { jsWorkerSource, runnerSpec } from "./source.js";

const judge = judges["min-stack"];
const worker = jsWorkerSource();
const boundary = "signed 32-bit bid boundaries";

function failedCases(Candidate) {
  let response;
  const self = {
    __codetrialEntry: Candidate,
    postMessage(message) {
      response = message;
    },
  };
  const spec = runnerSpec(judge);
  runInNewContext(worker, { self, performance });
  self.onmessage({ data: { spec, name: spec.className } });
  assert.equal(response.results.length, spec.cases.length);
  return spec.cases
    .filter((row, index) => {
      const result = response.results[index];
      assert.equal(result.error, undefined, row.label);
      return !checkAnswer(spec, row, result.actual);
    })
    .map((row) => row.label);
}

class TwoStacks {
  values = [];
  minimums = [];

  push(value) {
    this.values.push(value);
    this.minimums.push(Math.min(value, this.minimums.at(-1) ?? value));
  }

  pop() {
    this.values.pop();
    this.minimums.pop();
  }

  top() {
    return this.values.at(-1);
  }

  getMin() {
    return this.minimums.at(-1);
  }
}

class NarrowDifference {
  differences = [];

  push(value) {
    if (this.differences.length === 0) this.minimum = value;
    const difference = (value - this.minimum) | 0;
    this.differences.push(difference);
    if (difference < 0) this.minimum = value;
  }

  pop() {
    const difference = this.differences.pop();
    if (difference < 0) this.minimum = (this.minimum - difference) | 0;
  }

  top() {
    const difference = this.differences.at(-1);
    return difference < 0 ? this.minimum : (this.minimum + difference) | 0;
  }

  getMin() {
    return this.minimum;
  }
}

class NarrowMarker {
  values = [];

  push(value) {
    if (this.values.length === 0) this.minimum = value;
    if (value < this.minimum) {
      this.values.push((2 * value - this.minimum) | 0);
      this.minimum = value;
    } else {
      this.values.push(value);
    }
  }

  pop() {
    const marker = this.values.pop();
    if (marker < this.minimum) this.minimum = (2 * this.minimum - marker) | 0;
  }

  top() {
    return Math.max(this.minimum, this.values.at(-1));
  }

  getMin() {
    return this.minimum;
  }
}

test("a two-stack implementation passes every Min Stack case", () => {
  assert.deepEqual(failedCases(TwoStacks), []);
});

for (const Candidate of [NarrowDifference, NarrowMarker]) {
  test(`the bid boundary case rejects ${Candidate.name}`, () => {
    assert.ok(failedCases(Candidate).includes(boundary), Candidate.name);
  });
}
