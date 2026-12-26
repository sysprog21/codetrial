"""Single-account Sign in with ChatGPT client for a local Unix prototype."""

import base64
import fcntl
import hashlib
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
import os
from pathlib import Path
import secrets
import tempfile
import time
from urllib.error import HTTPError
from urllib.parse import parse_qs, urlencode, urlsplit
from urllib.request import Request, urlopen
from uuid import uuid4
import webbrowser

AUTH = "https://auth.openai.com"
TOKEN_ENDPOINT = f"{AUTH}/api/accounts/oauth/token"
API = "https://api.openai.com/v1"
DIRECT = "chatgpt.tokens.use.direct"
SCOPES = f"openid profile email offline_access resource.invoke {DIRECT}"


def request(url, *, token=None, form=None, payload=None):
    headers = {}
    data = None
    if token:
        headers["Authorization"] = f"Bearer {token}"
    if form is not None:
        data = urlencode(form).encode()
        headers["Content-Type"] = "application/x-www-form-urlencoded"
    if payload is not None:
        data = json.dumps(payload).encode()
        headers["Content-Type"] = "application/json"
        headers["Accept"] = "text/event-stream"
    try:
        return urlopen(Request(url, data, headers), timeout=60)
    except HTTPError as exc:
        with exc:
            try:
                body = json.load(exc)
                error = body.get("error")
                code = error.get("code") if isinstance(error, dict) else error
            except (AttributeError, ValueError):
                code = None
        if not isinstance(code, str) or not code.replace("_", "").isalnum() or len(code) > 100:
            code = "request_failed"
        raise RuntimeError(f"OpenAI HTTP {exc.code} ({code}).") from None


def read_json(url, **kwargs):
    with request(url, **kwargs) as response:
        return json.load(response)


def store(path, state):
    with tempfile.NamedTemporaryFile(mode="w", dir=path.parent, delete=False) as temp:
        pending = Path(temp.name)
        try:
            json.dump(state, temp)
            temp.flush()
            os.fsync(temp.fileno())
            pending.replace(path)
        finally:
            pending.unlink(missing_ok=True)


def update_session(state, tokens):
    scopes = tokens.get("scope", " ".join(state.get("scopes", []))).split()
    if DIRECT not in scopes or not tokens.get("access_token"):
        raise RuntimeError("ChatGPT plan usage was not granted.")
    state.update(
        access_token=tokens["access_token"],
        refresh_token=tokens.get("refresh_token", state.get("refresh_token")),
        expires_at=time.time() + int(tokens["expires_in"]),
        scopes=scopes,
    )


class Subscription:
    def __init__(self, folder):
        self.folder = folder
        self.path = folder / "subscription.json"

    def _locked(self):
        self.folder.mkdir(mode=0o700, parents=True, exist_ok=True)
        lock = (self.folder / ".lock").open("a")
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            lock.close()
            raise RuntimeError("Another process is updating the sign-in session.") from None
        return lock

    def _load(self):
        return json.loads(self.path.read_text()) if self.path.exists() else {}

    def login(self):
        import jwt

        with self._locked():
            saved = self._load()
            if "host_id" not in saved:
                saved["host_id"] = f"urn:uuid:{uuid4()}"
                store(self.path, saved)
            state, nonce, verifier = (secrets.token_urlsafe(32) for _ in range(3))
            challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest())
            callback = {}

            class Callback(BaseHTTPRequestHandler):
                def log_message(self, *_):
                    pass

                def do_GET(self):
                    parts = urlsplit(self.path)
                    params = parse_qs(parts.query)
                    supplied_state = params.get("state", [""])
                    if (parts.path != "/auth/callback" or len(supplied_state) != 1
                            or not secrets.compare_digest(supplied_state[0].encode(), state.encode())):
                        self.send_error(404)
                        return
                    callback.update({key: values[0] for key, values in params.items()})
                    self.send_response(200)
                    self.send_header("Content-Type", "text/plain; charset=utf-8")
                    self.send_header("Cache-Control", "no-store")
                    self.end_headers()
                    self.wfile.write(b"Return to your terminal to check sign-in.")

            with HTTPServer(("127.0.0.1", 0), Callback) as server:
                server.timeout = 1
                redirect = f"http://127.0.0.1:{server.server_port}/auth/callback"
                client_id = saved.get("client_id", "dynamic_agent_client")
                params = {
                    "client_id": client_id, "ext_agent_host_id": saved["host_id"],
                    "response_type": "code", "redirect_uri": redirect,
                    "scope": SCOPES, "resource": API, "state": state, "nonce": nonce,
                    "code_challenge_method": "S256",
                    "code_challenge": challenge.rstrip(b"=").decode(),
                }
                if client_id == "dynamic_agent_client":
                    params["agent_name_hint"] = "CodeTrial Voice Prototype"
                elif saved.get("id_token"):
                    params["id_token_hint"] = saved["id_token"]
                print("Continue with ChatGPT in your browser.")
                if not webbrowser.open(f"{AUTH}/api/accounts/authorize?{urlencode(params)}"):
                    raise RuntimeError("Could not open your system browser.")
                deadline = time.monotonic() + 180
                while not callback and time.monotonic() < deadline:
                    server.handle_request()

            if callback.get("error") or not callback.get("code"):
                raise RuntimeError("Sign-in was declined, failed, or timed out.")
            issued = callback.get("client_id", client_id)
            if client_id != "dynamic_agent_client" and issued != client_id:
                raise RuntimeError("OAuth client ID changed during sign-in.")
            if not issued.startswith("oaiapp_"):
                raise RuntimeError("OpenAI did not return an issued client ID.")
            tokens = read_json(TOKEN_ENDPOINT, form={
                "grant_type": "authorization_code", "client_id": issued,
                "code": callback["code"], "code_verifier": verifier,
                "redirect_uri": redirect, "resource": API,
            })
            identity_token = tokens["id_token"]
            jwks = jwt.PyJWKClient(f"{AUTH}/.well-known/jwks.json", timeout=10)
            key = jwks.get_signing_key_from_jwt(identity_token)
            claims = jwt.decode(
                identity_token, key.key, algorithms=["RS256"], issuer=AUTH, audience=issued,
                options={"require": ["sub", "exp", "iat", "nonce"]}, leeway=5,
            )
            if claims["nonce"] != nonce or not claims["sub"]:
                raise RuntimeError("Could not verify the sign-in identity.")
            if saved.get("subject", claims["sub"]) != claims["sub"]:
                raise RuntimeError("Sign in with the originally registered account.")
            session = dict(host_id=saved["host_id"], client_id=issued,
                           subject=claims["sub"], id_token=identity_token)
            update_session(session, tokens)
            store(self.path, session)
        print("ChatGPT plan authorization saved.")

    def token(self):
        with self._locked():
            saved = self._load()
            if DIRECT not in saved.get("scopes", []) or not saved.get("access_token"):
                raise RuntimeError("Run the login command to authorize your ChatGPT plan.")
            if saved["expires_at"] < time.time() + 60:
                if not saved.get("refresh_token"):
                    raise RuntimeError("Session expired. Run the login command.")
                tokens = read_json(TOKEN_ENDPOINT, form={
                    "grant_type": "refresh_token", "refresh_token": saved["refresh_token"],
                    "client_id": saved["client_id"], "resource": API,
                })
                update_session(saved, tokens)
                store(self.path, saved)
            return saved["access_token"]

    def models(self):
        data = read_json(f"{API}/models", token=self.token())
        return [item["slug"] for item in data["models"] if item.get("visibility") == "list"]

    def respond(self, model, instructions, history):
        payload = {"model": model, "instructions": instructions, "input": history,
                   "store": False, "stream": True}
        with request(f"{API}/responses", token=self.token(), payload=payload) as response:
            yield from response_deltas(response)


def response_deltas(response):
    data = []
    for raw in response:
        line = raw.decode().rstrip("\r\n")
        if line.startswith("data:"):
            data.append(line.removeprefix("data:").lstrip())
        elif not line and data:
            payload = "\n".join(data)
            data.clear()
            if payload == "[DONE]":
                break
            event = json.loads(payload)
            kind = event.get("type")
            if kind == "response.output_text.delta":
                yield event["delta"]
            elif kind == "response.completed":
                return
            elif kind in ("response.failed", "response.incomplete", "error"):
                error = event.get("response", {}).get("error") or {}
                code = error.get("code") or event.get("code") or kind
                raise RuntimeError(f"ChatGPT ended the request ({code}).")
    raise RuntimeError("ChatGPT stream closed before completion.")
