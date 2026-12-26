"""The browser check's driver and clip validator, run under node."""

import json
import shutil
import subprocess
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]

# `soakInterview` of the driver over the log batches its polls would read, on a
# clock that only its own sleeps move. Prints what it recorded and the error it
# ended with.
SOAK = r"""
const fs = require("node:fs");
const vm = require("node:vm");
const judge = require("./scripts/soak-judge.cjs");
const [room, batches] = JSON.parse(process.argv[1]);
const driver = fs.readFileSync("scripts/browser-check.cjs", "utf8");
const from = driver.indexOf("async function soakInterview(");
const source = driver.slice(from, driver.indexOf("\n}\n", from) + 2);
let clock = 0;
const context = vm.createContext({
  ...judge,
  soakSeconds: 1,
  soakVerdictMode: "strict",
  soakSummary: null,
  RESUME_GRACE_MS: 45_000,
  SETTLE: {},
  InconclusiveSoak: Error,
  Date: { now: () => clock },
  sleep: async (ms) => {
    clock += ms;
  },
  serverLogTail: () => () => batches.shift() ?? "",
  reportRotationLines: () => {},
  listRoomParticipants: async () => [],
  agentParticipantIdentities: () => ["agent"],
  console: { log: () => {} },
  process: { env: {} },
});
vm.runInContext(source, context);
context
  .soakInterview({}, room, "agent", [], false)
  .then(() => null, (error) => error.message)
  .then((error) => {
    const { verdict, structural_verdict } = context.soakSummary;
    console.log(
      JSON.stringify({ verdict, structural_verdict, error, unread: batches.length }),
    );
  });
"""

# The errors of a clip of 8.001 seconds, whose quiet part starts between two
# whole-second frames, with sound at its opening and from the given sample on.
CLIP = r"""
const crypto = require("node:crypto");
const { validateClipBytes, wavBytes } = require("./scripts/long-interview-schedule.cjs");
const samples = new Array(128016).fill(0);
for (const from of [0, JSON.parse(process.argv[1])])
  samples.fill(8000, from, from + 1600);
const bytes = wavBytes(samples);
const entry = {
  clip_id: "clip",
  text: "",
  format: { sample_rate: 16000, channels: 1 },
  trailing_quiet_s: 5,
  duration_ms: 8001,
  sha256: crypto.createHash("sha256").update(bytes).digest("hex"),
};
console.log(JSON.stringify(validateClipBytes(entry, bytes)));
"""


@unittest.skipUnless(shutil.which("node"), "node is not installed")
class BrowserCheckScripts(unittest.TestCase):
    def node(self, script, value):
        done = subprocess.run(
            ["node", "-e", script, json.dumps(value)],
            cwd=ROOT,
            capture_output=True,
            text=True,
            timeout=60,
            check=False,
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        return json.loads(done.stdout)

    def test_a_goaway_that_expires_after_the_last_judgement_fails_the_soak(self):
        room = "interview-browser-1"
        ids = "pid=7 session=1 episode=1"
        swap = (
            f"Gemini requested a transport restart in 50s; room={room}\n"
            f"replacement start: {ids} trigger=goaway old_socket=1 obligation=none"
            f" obligation_origin=none advisories=0 interview_ms=1000 room={room}\n"
            "replacement: at=1:00.000 resumed=true trigger=goaway handover=resumed"
            " fallback=none rotation_gap_ms=500 checkpoint_age=none owed=true"
            f" (candidate=false) owed_chars=0 editor_chars=0 {ids} replacement=1"
            " old_socket=1 new_socket=2 obligation=none interview_ms=1000"
            f" room={room}\n"
            f"replacement end: {ids} result=installed trigger=goaway old_socket=1"
            " new_socket=2 replacement=1 attempt=1 resume_tried=true obligation=none"
            " notice_ms=900 setup_ms=200 connected_ms=1150 opener_ms=1400"
            f" install_ms=1410 interview_ms=2410 room={room}\n"
        )
        passed = self.node(SOAK, [room, [swap]])
        self.assertIsNone(passed["error"])
        self.assertEqual(passed["verdict"], "pass")

        # Read by the refresh that follows the wait for the last reply.
        late = self.node(SOAK, [room, [swap, "", f"goaway expired: room={room}\n"]])
        self.assertEqual(late["unread"], 0)
        self.assertEqual(late["structural_verdict"], "fail")
        self.assertIn("closed the socket before a held GoAway", late["error"])

    def test_a_loud_tail_is_found_whatever_the_clip_length_in_samples(self):
        tail = "clip: the trailing quiet is not quiet"
        self.assertNotIn(tail, self.node(CLIP, 8000))
        self.assertIn(tail, self.node(CLIP, 100000))


if __name__ == "__main__":
    unittest.main()
