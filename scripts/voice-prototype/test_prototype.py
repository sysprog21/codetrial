import io
import json
import unittest

from interview import HINTS, HINT_REQUEST, Interview
from subscription import response_deltas


def events(*items):
    return io.BytesIO(
        b"".join(b"data: " + json.dumps(item).encode() + b"\n\n" for item in items)
    )


class VoicePrototypeTests(unittest.TestCase):
    def test_consecutive_hint_requests_advance_the_ladder(self):
        session = Interview()
        for turn, phrase in enumerate(("Can I get a hint?", "Another hint please.")):
            with self.subTest(phrase=phrase):
                self.assertIsNotNone(HINT_REQUEST.fullmatch(phrase))
                self.assertEqual(session.hint(), HINTS[turn])
                self.assertEqual(session.hints, turn + 1)

    def test_stream_requires_completion(self):
        delta = {"type": "response.output_text.delta", "delta": "Hello."}
        self.assertEqual(
            list(response_deltas(events(delta, {"type": "response.completed"}))),
            ["Hello."],
        )
        with self.assertRaisesRegex(RuntimeError, "closed before completion"):
            list(response_deltas(events(delta)))

    def test_usage_limit_aborts_the_stream(self):
        code = "subscription_sharing_usage_limit_exceeded"
        failure = {"type": "response.failed", "response": {"error": {"code": code}}}
        with self.assertRaisesRegex(RuntimeError, code):
            list(response_deltas(events(failure)))


if __name__ == "__main__":
    unittest.main()
