# CodeTrial voice interview prototype

This standalone macOS terminal prototype explores the voice cascade discussed in
[issue #105](https://github.com/sysprog21/codetrial/issues/105). It runs an
English Two Sum interview. Faster Whisper transcribes recordings locally.
Sign in with ChatGPT authorizes streaming text inference through the Responses
API. Kokoro synthesizes the replies locally. The prototype uses manual recording
boundaries and works independently of the CodeTrial LiveKit interface.

## Setup

From this directory, use Python 3.12 and install the speech dependencies:

```sh
brew install portaudio espeak-ng
python3.12 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
mkdir -p models
curl -fL https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.1/kokoro-v1.0.int8.onnx -o models/kokoro-v1.0.int8.onnx
curl -fL https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.1/voices-v1.0.bin -o models/voices-v1.0.bin
```

Faster Whisper downloads the English base model on first use. Use an eligible
ChatGPT account and grant plan access when the system browser opens. In
[ChatGPT usage settings](https://chatgpt.com/settings/usage), disable spending
additional credits after reaching the plan limit if that option is shown. The
prototype has no API key, Gemini Live, or paid API fallback.

```sh
python interview.py login
python interview.py models
python interview.py check --model MODEL_ID
python interview.py run --model MODEL_ID
```

Replace `MODEL_ID` with an ID from `models`. Press Enter to begin recording, then
Enter again to send the turn. Request a hint by saying “Can I get a hint?” or
“Another hint, please,” or type `/hint`. The local hint ladder logs each hint
level. Press Ctrl+C during a reply to interrupt it, or type `/quit` at the
candidate prompt to leave.

The timing output measures from recording submission to the first playback
request. It includes transcription, inference and synthesis, and excludes
hardware output buffering. It is distinct from issue #105's end-of-speech to
first-audio measurement.

Audio stays local. The transcript and spoken dialogue are sent to OpenAI for
inference. OAuth credentials are kept in a protected, ignored `.session/`
directory. Revoke access using ChatGPT settings.

## Checks

```sh
python -m unittest -v
python interview.py audio-check sample.wav
```

The audio check transcribes and speaks a local WAV without signing in.
A full voice session was exercised with synthetic candidate audio, GPT-6.2 Sol
via ChatGPT plan authorization and local Kokoro playback.
