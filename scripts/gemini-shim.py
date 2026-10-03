#!/usr/bin/env python3
"""Answer Gemini `generateContent` calls from a local llama.cpp server.

CodeTrial's report, interim-review, phase-judgment, help-grade and task-review
calls, and the text interviewer in `tests/interview_behavior.rs`, speak
Gemini's REST API. This shim accepts that
envelope, forwards it to llama-server's OpenAI-compatible
`/v1/chat/completions`, and answers in Gemini's shape, so the Rust side only
needs `CODETRIAL_GEMINI_REST_BASE` pointed here. Function declarations, calls
and responses are carried across as OpenAI tools, so run llama-server with
`--jinja`. Images (a whiteboard report's phase checkpoints) and audio (peer
transcription) are carried as OpenAI image and audio parts, which llama-server
reads only with the model's `--mmproj` projector, and only for the media that
projector handles; otherwise it refuses the request, and that refusal reaches
the caller rather than a report written without the drawing. The live
interviewer socket is not handled; it still goes to Google.

    llama-server -m model.gguf --mmproj mmproj.gguf --port 8080 -ngl 99 \
        -c 32768 --jinja
    scripts/gemini-shim.py --listen 127.0.0.1:8090 --llama http://127.0.0.1:8080 \
        --thinking off
    CODETRIAL_GEMINI_REST_BASE=http://127.0.0.1:8090 make web

Standard library only, so it runs wherever the test gate's Python does.
"""

import argparse
import http.client
import json
import re
import sys
import time
import traceback
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ROUTE = re.compile(r"^/v1beta/models/([^/:]+):generateContent$")

# How long one request may hold llama-server. The Rust side gives a local report
# attempt 45 seconds (LOCAL_REPORT_ATTEMPT_TIMEOUT) and then retries, but the
# shim does not see it leave, so a longer wait here kept the GPU generating an
# answer nobody would read while the retry queued behind it. Closing the
# upstream socket is what stops llama-server, within about two seconds, so the
# default matches that deadline; --upstream-timeout changes it. A caller that
# gives up sooner says so in X-Server-Timeout, Google's own header for it, and
# is held to that instead: a quiet-pause review waits 12 seconds.
UPSTREAM_TIMEOUT_S = 45

# For a request that names no output limit. llama-server's own default is none,
# so a model that falls into repeating itself writes until the context is full:
# an interviewer turn in the behavior check ran past 9,900 tokens. With a limit
# that turn ends as MAX_TOKENS instead, which the caller sees and a hang hides.
# Thinking counts against it too.
#
# Sized to finish inside UPSTREAM_TIMEOUT_S, or the limit never arrives: gemma-4-
# 12b on a 5070 Ti writes about 77 tokens a second, so 4096 took 53 seconds and
# would now end as a timeout. 2048 takes about 27. The longest turn seen with
# thinking off was 93 tokens, and with it on the reasoning ran to about 300.
DEFAULT_MAX_TOKENS = 2048

# Gemma 4's thought-channel markup. With thinking turned off, a model that has
# nothing to say opens an empty thought channel instead of stopping, closes it
# and opens another, until the output limit: the interim review's "return
# nothing" case spent 512 tokens and seven seconds that way, and the markup came
# back as three notes.
#
# Not a stop at the first opener, which is what this used to be: after a tool
# response the model writes one or two empty channels and then its real reply,
# and stopping at the first one returned 27 of 28 such turns empty. Replayed
# against those turns, a stop at the fourth consecutive opener let all 28 reply
# and still ended the empty case in about 13 tokens; at the third, 2 of 28 were
# cut off. Whatever markup reaches the text is taken back out.
THOUGHT_BLOCK = "<|channel>thought\n<channel|>"
THOUGHT_LOOP = "<channel|>" + THOUGHT_BLOCK * 2 + "<|channel>"
THOUGHT_MARKUP = re.compile(r"<\|channel>.*?(?:<channel\|>|$)|<channel\|>", re.S)


def convert_schema(node):
    """Gemini's OpenAPI subset to the JSON Schema llama.cpp compiles to a grammar.

    Types are upper-case enum names there and lower-case here, `nullable`
    becomes an `anyOf` with null, and `propertyOrdering` becomes the order of
    `properties`, which is the order the grammar emits keys in. Objects are
    closed, so the model cannot pad a report with fields nobody reads.
    """
    if isinstance(node, list):
        return [convert_schema(item) for item in node]
    if not isinstance(node, dict):
        return node
    out = {}
    for key, value in node.items():
        if key in ("propertyOrdering", "nullable"):
            continue
        if key == "type" and isinstance(value, str):
            out["type"] = value.lower()
        elif key == "properties":
            order = node.get("propertyOrdering") or []
            names = [n for n in order if n in value] + [
                n for n in value if n not in order
            ]
            out["properties"] = {n: convert_schema(value[n]) for n in names}
        else:
            out[key] = convert_schema(value)
    if out.get("type") == "object":
        out.setdefault("additionalProperties", False)
    if node.get("nullable"):
        return {"anyOf": [out, {"type": "null"}]}
    return out


def parts_text(content):
    return "".join(part.get("text", "") for part in content.get("parts", []))


def to_tools(body):
    """Gemini `functionDeclarations` as OpenAI function tools.

    A declaration without parameters still gets an empty object schema, which
    is what a chat template expects to render.
    """
    tools = []
    for group in body.get("tools", []):
        for declaration in group.get("functionDeclarations", []):
            parameters = declaration.get("parameters")
            tools.append(
                {
                    "type": "function",
                    "function": {
                        "name": declaration["name"],
                        "description": declaration.get("description", ""),
                        "parameters": convert_schema(parameters)
                        if parameters
                        else {"type": "object", "properties": {}},
                    },
                }
            )
    return tools


def to_messages(contents):
    """Gemini turns as OpenAI messages, function calls and responses included.

    Gemini pairs a `functionResponse` with its call by name and order, where
    OpenAI pairs them by id. A call that arrives without an id gets one here,
    and each response takes the id of the oldest unanswered call of the same
    name, so two calls to one tool in a turn are answered in the order made.
    """
    messages = []
    unanswered = []
    for turn, content in enumerate(contents):
        parts = content.get("parts", [])
        text = parts_text(content)
        calls = [part["functionCall"] for part in parts if "functionCall" in part]
        answers = [
            part["functionResponse"] for part in parts if "functionResponse" in part
        ]
        if content.get("role") == "model":
            message = {"role": "assistant", "content": text}
            if calls:
                message["tool_calls"] = []
                for index, call in enumerate(calls):
                    call_id = call.get("id") or f"call_{turn}_{index}"
                    unanswered.append((call_id, call["name"]))
                    message["tool_calls"].append(
                        {
                            "id": call_id,
                            "type": "function",
                            "function": {
                                "name": call["name"],
                                "arguments": json.dumps(call.get("args", {})),
                            },
                        }
                    )
            messages.append(message)
            continue
        for answer in answers:
            match = next(
                (pending for pending in unanswered if pending[0] == answer.get("id")),
                None,
            ) or next(
                (pending for pending in unanswered if pending[1] == answer["name"]),
                None,
            )
            if match:
                unanswered.remove(match)
            messages.append(
                {
                    "role": "tool",
                    "tool_call_id": match[0] if match else f"call_{turn}_orphan",
                    "content": json.dumps(answer.get("response", {})),
                }
            )
        if any("inlineData" in part for part in parts):
            messages.append({"role": "user", "content": to_content_parts(parts)})
        elif text or not answers:
            messages.append({"role": "user", "content": text})
    return messages


# Gemini audio types OpenAI's `input_audio` part can name, by its format word.
AUDIO_FORMATS = {"audio/wav": "wav", "audio/x-wav": "wav", "audio/mpeg": "mp3"}


def to_content_parts(parts):
    """A user turn with media as OpenAI content parts, in Gemini's order.

    A whiteboard report labels each checkpoint image with the text part before
    it, so the order is kept; dropping the images would leave the labels and let
    the model write about a drawing it never saw. Peer transcription sends WAV
    through the same base, and audio sent as an image would be misread rather
    than refused, so each type takes its own part and any other is refused.
    """
    content = []
    for part in parts:
        if "text" in part:
            content.append({"type": "text", "text": part["text"]})
        elif "inlineData" in part:
            media = part["inlineData"]
            mime, data = media["mimeType"], media["data"]
            if mime.startswith("image/"):
                content.append(
                    {
                        "type": "image_url",
                        "image_url": {"url": f"data:{mime};base64,{data}"},
                    }
                )
            elif mime in AUDIO_FORMATS:
                content.append(
                    {
                        "type": "input_audio",
                        "input_audio": {"data": data, "format": AUDIO_FORMATS[mime]},
                    }
                )
            else:
                raise ValueError(f"inline data of type {mime} has no OpenAI part")
    return content


def to_chat_request(body, thinking_off=False):
    # Forwarded, a request with nothing to answer is an empty chat, and the
    # caller would get whatever llama-server makes of that instead of a 400.
    if not body.get("contents"):
        raise ValueError("no contents")
    messages = []
    system = body.get("systemInstruction")
    if system:
        messages.append({"role": "system", "content": parts_text(system)})
    messages.extend(to_messages(body.get("contents", [])))

    config = body.get("generationConfig", {})
    request = {"messages": messages, "stream": False}
    tools = to_tools(body)
    if tools:
        request["tools"] = tools
    if "temperature" in config:
        request["temperature"] = config["temperature"]
    if "seed" in config:
        request["seed"] = config["seed"]
    request["max_tokens"] = config.get("maxOutputTokens", DEFAULT_MAX_TOKENS)
    if config.get("responseMimeType") == "application/json":
        # responseSchema is Gemini's OpenAPI subset; responseJsonSchema, which
        # the document reads send, is JSON Schema already and goes as it is.
        if "responseSchema" in config:
            schema = convert_schema(config["responseSchema"])
        else:
            schema = config.get("responseJsonSchema")
        if schema is not None:
            request["response_format"] = {
                "type": "json_schema",
                "json_schema": {"name": "response", "strict": True, "schema": schema},
            }
        else:
            # Gemini answers bare JSON here, and the phase judge parses it as
            # it comes. Left free, gemma-4-12b wrapped it in a ```json fence,
            # and every judgment was thrown away unread.
            request["response_format"] = {"type": "json_object"}

    # The Rust side asks for no thinking because Gemini charges thinking tokens
    # against maxOutputTokens; a reasoning model here does the same, so honor it.
    stop = list(config.get("stopSequences", []))
    thinking = config.get("thinkingConfig", {})
    if (
        thinking_off
        or thinking.get("thinkingBudget") == 0
        or thinking.get("thinkingLevel") == "NONE"
    ):
        request["chat_template_kwargs"] = {"enable_thinking": False}
        stop.append(THOUGHT_LOOP)
    if stop:
        request["stop"] = stop
    return request


FINISH_REASONS = {"stop": "STOP", "tool_calls": "STOP", "length": "MAX_TOKENS"}


def to_parts(message):
    """An OpenAI assistant message as Gemini parts: its text, then its calls.

    Arguments arrive as a JSON string and leave as an object; a call that names
    none has none. Ones that do not parse, an empty or null string included, or
    that are not an object, are refused, which the caller gets as a 503:
    passed on empty they would become a call the model never made, run and
    scored as if it had, hiding the very failure a local model is measured on.
    """
    parts = []
    text = THOUGHT_MARKUP.sub("", message.get("content") or "")
    calls = message.get("tool_calls") or []
    if text or not calls:
        parts.append({"text": text})
    for call in calls:
        function = call.get("function", {})
        args = json.loads(function.get("arguments", "{}"))
        # NaN and infinity parse here but are not JSON to the caller.
        json.dumps(args, allow_nan=False)
        if not isinstance(args, dict):
            raise ValueError(f"tool call arguments are not an object: {args!r}")
        parts.append(
            {
                "functionCall": {
                    "id": call.get("id", ""),
                    "name": function.get("name", ""),
                    "args": args,
                }
            }
        )
    return parts


def token_count(usage, key):
    """One of llama-server's token counts, `None` if it sent none, refused
    unless it is one.

    Checked where it is read, so a float or `true` cannot go out to the Rust
    side as a count; the `ValueError` takes the same 503 path as any other
    answer of the wrong structure.
    """
    value = usage.get(key)
    if value is None:
        return None
    if type(value) is not int or value < 0:
        raise ValueError(f"usage.{key} is not a token count: {value!r}")
    return value


def usage_metadata(usage):
    """Gemini's `usageMetadata` for the counts llama-server sent, and no others.

    A missing count is left out rather than sent as 0: the behavior check's
    injection probe stops spending on an absent `totalTokenCount`, but reads a
    present 0 as a call that cost nothing, so its token cap could never stop
    it. A total missing beside both of its parts is their sum.
    """
    prompt = token_count(usage, "prompt_tokens")
    completion = token_count(usage, "completion_tokens")
    total = token_count(usage, "total_tokens")
    if total is None and prompt is not None and completion is not None:
        total = prompt + completion
    counts = {
        "promptTokenCount": prompt,
        "candidatesTokenCount": completion,
        "totalTokenCount": total,
    }
    return {key: value for key, value in counts.items() if value is not None}


def to_gemini_response(chat):
    # An answer with no choice, or a choice with no message, is a broken reply
    # rather than an empty one, and raises so the caller gets a retryable 503.
    choices = chat["choices"]
    if not choices:
        raise ValueError("llama-server answered with no choices")
    choice = choices[0]
    usage = chat.get("usage") or {}
    answer = {
        "candidates": [
            {
                "content": {
                    "role": "model",
                    "parts": to_parts(choice["message"]),
                },
                "finishReason": FINISH_REASONS.get(
                    choice.get("finish_reason"), "OTHER"
                ),
            }
        ],
        "modelVersion": chat.get("model", "local"),
    }
    metadata = usage_metadata(usage)
    if metadata:
        answer["usageMetadata"] = metadata
    return answer


def upstream_deadline(headers, ceiling):
    """The caller's own deadline from X-Server-Timeout, never past the
    shim's; a missing or unreadable one leaves the shim's."""
    try:
        caller = float(headers.get("X-Server-Timeout", ""))
    except ValueError:
        return ceiling
    return min(caller, ceiling) if caller > 0 else ceiling


class Handler(BaseHTTPRequestHandler):
    llama = "http://127.0.0.1:8080"
    upstream_timeout = UPSTREAM_TIMEOUT_S
    thinking_off = False

    def do_POST(self):
        match = ROUTE.match(self.path.split("?", 1)[0])
        if not match:
            self.reply(404, error_body(404, f"no route for {self.path}"))
            return
        try:
            # No body, or a negative length that would read until the client
            # closes, is refused before anything is read.
            length = int(self.headers.get("Content-Length", ""))
            if length <= 0:
                raise ValueError("no request body")
            body = json.loads(self.rfile.read(length))
        except ValueError as error:
            self.log_message("bad request body: %s", error)
            self.reply(400, error_body(400, f"bad request body: {error}"))
            return

        # A body of the wrong shape, such as a function call with no name, is
        # the caller's error; left to raise, it closed the connection unanswered.
        # The same exceptions could come from a bug in the translation, and the
        # Rust side never retries a 400, so the traceback goes to the log for
        # whoever runs the shim to tell the two apart.
        try:
            request = to_chat_request(body, self.thinking_off)
        except (KeyError, TypeError, AttributeError, ValueError) as error:
            self.log_message(
                "unsupported request body: %r\n%s", error, traceback.format_exc()
            )
            self.reply(400, error_body(400, f"unsupported request body: {error!r}"))
            return
        started = time.monotonic()
        upstream = urllib.request.Request(
            f"{self.llama}/v1/chat/completions",
            data=json.dumps(request).encode(),
            headers={"Content-Type": "application/json"},
        )
        try:
            with urllib.request.urlopen(
                upstream,
                timeout=upstream_deadline(self.headers, self.upstream_timeout),
            ) as response:
                chat = json.load(response)
        except urllib.error.HTTPError as error:
            # Status passes through so the Rust retry rules see a 503 as a 503,
            # even when the error body itself breaks off or stalls.
            try:
                detail = error.read(500).decode(errors="replace")
            except (OSError, http.client.HTTPException) as read_error:
                detail = f"unreadable error body: {read_error}"
            self.log_message("upstream %d: %s", error.code, detail)
            self.reply(error.code, error_body(error.code, detail))
            return
        except (urllib.error.URLError, TimeoutError, ConnectionError) as error:
            self.log_message("upstream unreachable: %s", error)
            self.reply(503, error_body(503, f"llama-server unreachable: {error}"))
            return
        except (ValueError, http.client.HTTPException) as error:
            # A body cut short or not JSON: still a status the caller retries on.
            self.log_message("upstream answer unreadable: %s", error)
            self.reply(503, error_body(503, f"llama-server answer unreadable: {error}"))
            return

        # JSON of the wrong structure is as unreadable as JSON cut short, and
        # gets the same retryable status rather than a dropped connection.
        try:
            answer = to_gemini_response(chat)
        except (KeyError, IndexError, TypeError, AttributeError, ValueError) as error:
            self.log_message(
                "upstream answer untranslatable: %r\n%s", error, traceback.format_exc()
            )
            self.reply(
                503, error_body(503, f"llama-server answer untranslatable: {error!r}")
            )
            return
        meta = answer.get("usageMetadata", {})
        self.log_message(
            "%s -> %s: %s in, %s out, %s, %.1fs",
            match.group(1),
            answer["modelVersion"],
            meta.get("promptTokenCount", "?"),
            meta.get("candidatesTokenCount", "?"),
            answer["candidates"][0]["finishReason"],
            time.monotonic() - started,
        )
        self.reply(200, answer)

    def reply(self, status, payload):
        data = json.dumps(payload).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, format, *args):
        sys.stderr.write(f"[gemini-shim] {format % args}\n")


def error_body(code, message):
    return {
        "error": {
            "code": code,
            "message": message,
            "status": "UNAVAILABLE" if code == 503 else "ERROR",
        }
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument(
        "--listen", default="127.0.0.1:8090", help="host:port to serve on"
    )
    parser.add_argument(
        "--llama", default="http://127.0.0.1:8080", help="llama-server base URL"
    )
    parser.add_argument(
        "--upstream-timeout",
        type=float,
        default=UPSTREAM_TIMEOUT_S,
        help="seconds one request may hold llama-server (default: %(default)s)",
    )
    parser.add_argument(
        "--thinking",
        choices=["request", "off"],
        default="request",
        help="follow each request's thinkingConfig, or turn thinking off for all;"
        " a request that names none leaves a reasoning model thinking",
    )
    args = parser.parse_args()

    host, _, port = args.listen.rpartition(":")
    Handler.llama = args.llama.rstrip("/")
    Handler.upstream_timeout = args.upstream_timeout
    Handler.thinking_off = args.thinking == "off"
    server = ThreadingHTTPServer((host or "127.0.0.1", int(port)), Handler)
    sys.stderr.write(f"[gemini-shim] {args.listen} -> {Handler.llama}\n")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
