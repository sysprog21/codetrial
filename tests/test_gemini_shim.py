import http.client
import importlib.util
import json
import threading
import unittest
import urllib.error
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location(
    "gemini_shim", ROOT / "scripts/gemini-shim.py"
)
SHIM = importlib.util.module_from_spec(SPEC)
assert SPEC.loader
SPEC.loader.exec_module(SHIM)

# The least a request must hold for the shim to forward it.
HI = [{"parts": [{"text": "hi"}]}]


class ToolTranslationTests(unittest.TestCase):
    def test_declarations_become_function_tools(self):
        tools = SHIM.to_tools(
            {
                "tools": [
                    {
                        "functionDeclarations": [
                            {"name": "read_editor", "description": "Read it."},
                            {
                                "name": "log_hint",
                                "description": "Record a hint.",
                                "parameters": {
                                    "type": "OBJECT",
                                    "properties": {"requested": {"type": "BOOLEAN"}},
                                    "required": ["requested"],
                                },
                            },
                        ]
                    }
                ]
            }
        )
        self.assertEqual(
            [tool["function"]["name"] for tool in tools], ["read_editor", "log_hint"]
        )
        self.assertEqual(
            tools[0]["function"]["parameters"], {"type": "object", "properties": {}}
        )
        self.assertEqual(
            tools[1]["function"]["parameters"]["properties"]["requested"],
            {"type": "boolean"},
        )

    def test_a_call_and_its_answer_share_an_id(self):
        messages = SHIM.to_messages(
            [
                {"role": "user", "parts": [{"text": "Hint?"}]},
                {
                    "role": "model",
                    "parts": [
                        {
                            "functionCall": {
                                "name": "log_hint",
                                "args": {"requested": True},
                            }
                        }
                    ],
                },
                {
                    "role": "user",
                    "parts": [
                        {
                            "functionResponse": {
                                "name": "log_hint",
                                "response": {"result": "clue"},
                            }
                        }
                    ],
                },
            ]
        )
        self.assertEqual([m["role"] for m in messages], ["user", "assistant", "tool"])
        call = messages[1]["tool_calls"][0]
        self.assertEqual(json.loads(call["function"]["arguments"]), {"requested": True})
        self.assertEqual(messages[2]["tool_call_id"], call["id"])
        self.assertEqual(json.loads(messages[2]["content"]), {"result": "clue"})

    def test_two_calls_to_one_tool_are_answered_in_order(self):
        messages = SHIM.to_messages(
            [
                {
                    "role": "model",
                    "parts": [
                        {"functionCall": {"name": "read_editor"}},
                        {"functionCall": {"name": "read_editor"}},
                    ],
                },
                {
                    "role": "user",
                    "parts": [
                        {
                            "functionResponse": {
                                "name": "read_editor",
                                "response": {"n": 1},
                            }
                        },
                        {
                            "functionResponse": {
                                "name": "read_editor",
                                "response": {"n": 2},
                            }
                        },
                    ],
                },
            ]
        )
        ids = [call["id"] for call in messages[0]["tool_calls"]]
        self.assertEqual(len(set(ids)), 2)
        self.assertEqual([m["tool_call_id"] for m in messages[1:]], ids)

    def test_a_reply_with_calls_becomes_function_call_parts(self):
        parts = SHIM.to_parts(
            {
                "content": "",
                "tool_calls": [
                    {
                        "id": "abc",
                        "function": {
                            "name": "log_hint",
                            "arguments": '{"requested":true}',
                        },
                    },
                    {
                        "id": "def",
                        "function": {"name": "read_editor"},
                    },
                ],
            }
        )
        self.assertEqual(
            parts,
            [
                {
                    "functionCall": {
                        "id": "abc",
                        "name": "log_hint",
                        "args": {"requested": True},
                    }
                },
                {"functionCall": {"id": "def", "name": "read_editor", "args": {}}},
            ],
        )

    def test_arguments_that_are_not_a_json_object_are_refused(self):
        # Passed on empty, a cut-off call would run as one the model never made.
        # NaN and an overflowing number parse in Python, but written back they
        # are not JSON, and the Rust side would refuse the whole answer.
        # An empty or null string is a call cut off before its arguments came.
        for arguments in (
            "",
            None,
            '{"requested": tru',
            "[1]",
            '"hint"',
            '{"line": NaN}',
            '{"line": 1e400}',
            '{"line": -Infinity}',
        ):
            message = {
                "content": "",
                "tool_calls": [
                    {
                        "id": "abc",
                        "function": {"name": "log_hint", "arguments": arguments},
                    }
                ],
            }
            with self.assertRaises((ValueError, TypeError), msg=arguments):
                SHIM.to_parts(message)

    def test_a_plain_reply_stays_one_text_part(self):
        self.assertEqual(SHIM.to_parts({"content": "Hello."}), [{"text": "Hello."}])

    def test_a_missing_token_count_is_left_out_rather_than_zero(self):
        # The injection probe stops spending on an absent total; a 0 would read
        # as a free call and its token cap could never stop it.
        def usage(counts):
            chat = {"choices": [{"message": {"content": "ok"}}]}
            if counts is not None:
                chat["usage"] = counts
            return SHIM.to_gemini_response(chat).get("usageMetadata")

        self.assertIsNone(usage(None))
        self.assertIsNone(usage({}))
        self.assertEqual(
            usage({"prompt_tokens": 3, "completion_tokens": 1}),
            {"promptTokenCount": 3, "candidatesTokenCount": 1, "totalTokenCount": 4},
        )
        self.assertEqual(usage({"prompt_tokens": 3}), {"promptTokenCount": 3})
        self.assertEqual(
            usage({"prompt_tokens": 3, "completion_tokens": 1, "total_tokens": 9}),
            {"promptTokenCount": 3, "candidatesTokenCount": 1, "totalTokenCount": 9},
        )

    def test_a_report_request_is_unchanged_by_tools_support(self):
        request = SHIM.to_chat_request(
            {
                "contents": [{"parts": [{"text": "prompt"}]}],
                "generationConfig": {"thinkingConfig": {"thinkingBudget": 0}},
            }
        )
        self.assertNotIn("tools", request)
        self.assertEqual(request["messages"], [{"role": "user", "content": "prompt"}])
        self.assertEqual(request["chat_template_kwargs"], {"enable_thinking": False})
        self.assertEqual(request["stop"], [SHIM.THOUGHT_LOOP])

    def test_thinking_left_on_adds_no_stop(self):
        request = SHIM.to_chat_request({"contents": HI})
        self.assertNotIn("stop", request)
        self.assertEqual(request["max_tokens"], SHIM.DEFAULT_MAX_TOKENS)

    def test_thinking_can_be_turned_off_for_every_request(self):
        request = SHIM.to_chat_request({"contents": HI}, thinking_off=True)
        self.assertEqual(request["chat_template_kwargs"], {"enable_thinking": False})
        self.assertEqual(request["stop"], [SHIM.THOUGHT_LOOP])

    def test_the_loop_stop_leaves_room_for_empty_channels_before_a_reply(self):
        # Two empty channels and then a reply is what gemma writes after a tool
        # response; only a fourth opener in a row is the loop.
        reply = SHIM.THOUGHT_BLOCK * 2 + "Here is a nudge."
        self.assertNotIn(SHIM.THOUGHT_LOOP, reply)
        self.assertIn(SHIM.THOUGHT_LOOP, SHIM.THOUGHT_BLOCK * 4)

    def test_stop_sequences_pass_through(self):
        request = SHIM.to_chat_request(
            {
                "contents": HI,
                "generationConfig": {"stopSequences": ["END"]},
            }
        )
        self.assertEqual(request["stop"], ["END"])

    def test_json_without_a_schema_is_still_held_to_json(self):
        request = SHIM.to_chat_request(
            {
                "contents": HI,
                "generationConfig": {"responseMimeType": "application/json"},
            }
        )
        self.assertEqual(request["response_format"], {"type": "json_object"})
        self.assertNotIn("response_format", SHIM.to_chat_request({"contents": HI}))

    def test_a_json_schema_goes_as_it_is_and_an_openapi_one_is_converted(self):
        # A document read sends JSON Schema, whose open object must stay open.
        schema = {"type": "object", "properties": {"text": {"type": "string"}}}
        request = SHIM.to_chat_request(
            {
                "contents": HI,
                "generationConfig": {
                    "responseMimeType": "application/json",
                    "responseJsonSchema": schema,
                },
            }
        )
        self.assertEqual(request["response_format"]["json_schema"]["schema"], schema)
        request = SHIM.to_chat_request(
            {
                "contents": HI,
                "generationConfig": {
                    "responseMimeType": "application/json",
                    "responseSchema": {"type": "OBJECT", "properties": {}},
                },
            }
        )
        self.assertEqual(
            request["response_format"]["json_schema"]["schema"],
            {"type": "object", "properties": {}, "additionalProperties": False},
        )

    def test_checkpoint_images_reach_the_model_beside_their_labels(self):
        request = SHIM.to_chat_request(
            {
                "contents": [
                    {
                        "role": "user",
                        "parts": [
                            {"text": "Algorithm:"},
                            {"inlineData": {"mimeType": "image/png", "data": "QUJD"}},
                            {"text": "Write the report."},
                        ],
                    }
                ]
            }
        )
        self.assertEqual(
            request["messages"][-1]["content"],
            [
                {"type": "text", "text": "Algorithm:"},
                {
                    "type": "image_url",
                    "image_url": {"url": "data:image/png;base64,QUJD"},
                },
                {"type": "text", "text": "Write the report."},
            ],
        )

    def test_peer_audio_goes_as_audio_and_other_media_is_refused(self):
        def content(mime):
            part = {"inlineData": {"mimeType": mime, "data": "QUJD"}}
            request = SHIM.to_chat_request({"contents": [{"parts": [part]}]})
            return request["messages"][-1]["content"]

        for mime, word in (("audio/wav", "wav"), ("audio/mpeg", "mp3")):
            with self.subTest(mime=mime):
                self.assertEqual(
                    content(mime),
                    [
                        {
                            "type": "input_audio",
                            "input_audio": {"data": "QUJD", "format": word},
                        }
                    ],
                )
        with self.assertRaises(ValueError):
            content("video/mp4")

    def test_the_seed_passes_through(self):
        request = SHIM.to_chat_request(
            {"contents": HI, "generationConfig": {"seed": 71}}
        )
        self.assertEqual(request["seed"], 71)
        self.assertNotIn("seed", SHIM.to_chat_request({"contents": HI}))

    def test_the_caller_deadline_shortens_the_upstream_wait(self):
        self.assertEqual(SHIM.upstream_deadline({"X-Server-Timeout": "12"}, 45), 12)
        self.assertEqual(SHIM.upstream_deadline({"X-Server-Timeout": "90"}, 45), 45)
        for unusable in ({}, {"X-Server-Timeout": "soon"}, {"X-Server-Timeout": "0"}):
            self.assertEqual(SHIM.upstream_deadline(unusable, 45), 45, unusable)

    def test_thought_markup_is_removed_from_text(self):
        looped = "<|channel>thought\n<channel|>" * 3
        self.assertEqual(SHIM.to_parts({"content": looped}), [{"text": ""}])
        self.assertEqual(
            SHIM.to_parts({"content": "- A note.\n<|channel>thought\nhalf"}),
            [{"text": "- A note.\n"}],
        )


class UpstreamFailureTests(unittest.TestCase):
    def serve(self, handler):
        server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        return f"http://127.0.0.1:{server.server_address[1]}"

    def status_through_shim(
        self, upstream_body, declared_length, body=None, log=None, status=200
    ):
        class Upstream(BaseHTTPRequestHandler):
            def do_POST(self):
                self.rfile.read(int(self.headers["Content-Length"]))
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(declared_length))
                self.end_headers()
                self.wfile.write(upstream_body)
                self.close_connection = True

            def log_message(self, *args):
                pass

        class Shim(SHIM.Handler):
            llama = self.serve(Upstream)

            def log_message(self, format, *args):
                if log is not None:
                    log.append(format % args)

        request = urllib.request.Request(
            f"{self.serve(Shim)}/v1beta/models/local:generateContent",
            data=json.dumps({"contents": HI} if body is None else body).encode(),
            headers={"Content-Type": "application/json"},
        )
        try:
            with urllib.request.urlopen(request, timeout=10) as response:
                return response.status
        except urllib.error.HTTPError as error:
            return error.code

    def test_a_truncated_answer_is_a_503(self):
        body = b'{"choices": [{"message": {"content": "cut'
        self.assertEqual(self.status_through_shim(body, len(body) + 100), 503)

    def test_an_error_status_with_a_body_cut_short_still_passes_through(self):
        # 429 is a status the shim never makes up, so only a pass-through
        # returns it; its own translation failures are 503.
        body = b'{"error": "too many requ'
        status = self.status_through_shim(body, len(body) + 100, log=[], status=429)
        self.assertEqual(status, 429)

    def test_a_cut_off_tool_call_reaches_the_caller_as_a_logged_503(self):
        call = {"name": "log_hint", "arguments": '{"requested": tru'}
        message = {"content": "", "tool_calls": [{"function": call}]}
        body = json.dumps({"choices": [{"message": message}]}).encode()
        log = []
        self.assertEqual(self.status_through_shim(body, len(body), log=log), 503)
        self.assertTrue(any("untranslatable" in line for line in log), log)

    def test_an_answer_of_the_wrong_structure_is_a_503(self):
        for body in (
            b"[]",
            b"{}",
            b'{"choices": []}',
            b'{"choices": [{}]}',
            b'{"choices": "none"}',
            b'{"choices": [{"message": "x"}]}',
        ):
            with self.subTest(body=body):
                self.assertEqual(self.status_through_shim(body, len(body)), 503)

    def test_a_token_count_that_is_not_a_count_is_a_503(self):
        # A float or `true` passes a `%d`, and the total is never logged, so
        # each count is checked where it is read.
        for key, value in (
            ("prompt_tokens", "many"),
            ("completion_tokens", 1.5),
            ("total_tokens", True),
            ("prompt_tokens", -1),
        ):
            with self.subTest(key=key, value=value):
                usage = {"prompt_tokens": 3, "completion_tokens": 1, key: value}
                body = json.dumps(
                    {
                        "choices": [
                            {"message": {"content": "ok"}, "finish_reason": "stop"}
                        ],
                        "usage": usage,
                    }
                ).encode()
                self.assertEqual(self.status_through_shim(body, len(body)), 503)

    def test_a_whole_answer_is_a_200(self):
        body = json.dumps(
            {
                "choices": [{"message": {"content": "ok"}, "finish_reason": "stop"}],
                "usage": {"prompt_tokens": 3, "completion_tokens": 1},
            }
        ).encode()
        self.assertEqual(self.status_through_shim(body, len(body), log=[]), 200)

    def test_an_answer_that_is_not_json_is_a_503(self):
        body = b"<html>502 Bad Gateway</html>"
        self.assertEqual(self.status_through_shim(body, len(body)), 503)

    def test_a_body_of_the_wrong_shape_is_a_400(self):
        unnamed = {"role": "model", "parts": [{"functionCall": {"args": {}}}]}
        for body in (
            {"contents": [unnamed]},
            {"contents": "hi"},
            ["not", "an object"],
            [],
            {},
            {"contents": []},
        ):
            with self.subTest(body=body):
                log = []
                self.assertEqual(
                    self.status_through_shim(b"{}", 2, body=body, log=log), 400
                )
                # Logged with its traceback, since a shim bug raises the same.
                self.assertTrue(
                    any("unsupported request body" in line for line in log), log
                )
                self.assertTrue(any("Traceback" in line for line in log), log)

    def test_a_request_with_no_body_is_a_400(self):
        # A negative length used to read until the client closed, holding the
        # handler; it and a missing body are refused before any read.
        shim = urllib.parse.urlsplit(self.serve(SHIM.Handler))
        for length in (None, "0", "-1"):
            with self.subTest(length=length):
                connection = http.client.HTTPConnection(
                    shim.hostname, shim.port, timeout=5
                )
                self.addCleanup(connection.close)
                connection.putrequest("POST", "/v1beta/models/local:generateContent")
                if length is not None:
                    connection.putheader("Content-Length", length)
                connection.endheaders()
                self.assertEqual(connection.getresponse().status, 400)


if __name__ == "__main__":
    unittest.main()
