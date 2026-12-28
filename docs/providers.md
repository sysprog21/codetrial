# Provider pooling

Provider pooling spreads rooms over more than one LiveKit project, so
concurrent interviews draw on several projects' quotas instead of exhausting
one. A single-project deployment needs none of this and is unaffected by it.

Before a room token is minted, the server uses cached periodic probes and probes
only providers it tries until one is available. A fresh 429 excludes exhausted
connection minutes and a fresh 401/403 excludes a refused credential. The log
names the project and status without printing credentials. Startup rotation
summaries show provider ids and endpoint authorities (host and optional port);
provider debug output shows the host. Neither prints URL userinfo, paths, query
strings or fragments. Replacing a configured
credential takes effect after restarting the server. A probe that gets no
answer, or a failure status other than those three, leaves the project in
rotation. The startup `livekit quota:` line names such a project as unconfirmed;
later lines do so only when the list of unavailable projects changes.

## Adding a project

Add one `config/codetrial.env.<id>` per extra project, each with its own
`LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`, and optionally
`GOOGLE_API_KEY`. The credentials already in the environment or in
`config/codetrial.env.local` become the provider called `primary`.

The id is the part after `codetrial.env.`, and it must look like a GitHub
username: 1 to 39 letters, digits, or single dashes, with no leading, trailing,
or doubled dash. `primary` is reserved in any casing, so no file can shadow the
environment's credentials. `local` and `example` are the operator's own config
and the checked-in template, so neither is read as a project.

Ids are otherwise matched exactly, so on a case-insensitive filesystem
`codetrial.env.Foo` and `codetrial.env.foo` are one file, not two projects. A
file that does not parse, or that names only part of a provider, is skipped with
a warning on stderr rather than failing the load: an optional extra project must
not be able to stop the primary one from serving.

## Gemini credential failover

Set `GOOGLE_API_KEYS=first-key,second-key` to try Gemini credentials in order.
Whitespace around entries is ignored; empty entries and duplicate keys are
rejected. A list takes precedence over `GOOGLE_API_KEY` at the same level. A
provider's own credentials replace the global ones entirely: its
`GOOGLE_API_KEYS` replaces the global list, and a provider that sets only
`GOOGLE_API_KEY` uses that key and not the global list, so its rooms never bill
another project. Single-key configurations still work. A blank value of
`GOOGLE_API_KEYS` counts as unset.

Quota exhaustion and rejected or disabled keys select the next available key.
A key counts as rejected on a 401, on a 403 that is not about quota (including
one with no body, which is how a WebSocket handshake refusal arrives), and on a
400 whose reason names the key, such as `API_KEY_INVALID` or an IP, referrer or
app restriction. Quota failures put a key on a 60-second cooldown shared across
interviews in the same process, separately for Live and report requests.
Rejected keys are disabled for both for 60 seconds, except that a 403 with no
reason disables the key only for the kind of request that saw it. When every
key is out on quota, an interview waits for the first one back within its
restart budget instead of ending. A working key
stays selected for that interview; report failover leaves the Live key alone,
and moving to a backup does not wait out the failed key's backoff. Other
failures follow the existing retry rules without switching keys. Keys from the
same Google Cloud project share quota, so adding keys does not add quota to
that project.

A sole key is never taken out of rotation, because there is nothing to move to:
quota failures keep the retry budgets they always had, and a rejection is
reported as a rejection, rather than as an empty rotation, without disabling the
key for every later room.

An interview's first Live open retries within 30 seconds, the time one attempt
could always take, so an unreachable Gemini ends the room as quickly as before.
`check-gemini` selects keys the same way: it moves past rejected keys, trying no
more than an interview's first open would, and reports any other failure at
once.

Interim reviews never retry in place, and they share invalid-key failures and
quota cooldowns with the final report.

Switching keys keeps the LiveKit room and project, but starts a cold Gemini
session from the retained transcript, editor and interview state. Resumption
handles stay with their original key; seamless resumption across keys or
projects has not been verified.

## How a room finds its project

The id travels inside the room name, `interview-<id>-xxxxxxxx`. That is the
channel the web process uses to tell a separately launched
`codetrial run-livekit ROOM` which project the candidate was handed a token
for. Rooms minted by a single-provider deployment carry no id segment and
belong to `primary`.

Give both processes the same config directory: `config/` by default, or the
directory holding the `--config` file. `codetrial run-livekit` refuses a room
that names a project it cannot see, rather than joining the wrong one. An agent
that cannot read the config directory has a pool of one and an unresolvable id,
which is exactly the case that has to fail loudly.

## Choosing which project leads

`CODETRIAL_PROVIDER_ORDER` puts the projects it names at the front of the
rotation, in the order given, so an account with quota to burn is spent before
one that costs money. Anything it does not name keeps the order it already had
and follows: a pool is capacity, so an unnamed project stays in the rotation
rather than dropping out of it. A name no project answers to, or a name listed
twice, is reported on stderr and ignored.

Rooms that carry no provider segment resolve by id, so wherever a provider
called `primary` exists, leading the rotation with another project does not
re-point them. The exception is a pool built entirely from
`config/codetrial.env.<id>` files, which has no `primary` to resolve and falls
back to whichever project is first; there, and only there, this setting does
move which project answers for a segment-less room.

## Upgrade hazard: the first dashed id

Adding the first id that contains a dash is the one change worth draining old
processes for. A binary from before dashed ids were allowed splits the room name
at the first dash rather than the last, so it reads
`interview-eu-west-xxxxxxxx` as project `eu`. It then refuses the room, which is
the safe answer, unless a project really is named `eu`, in which case the
candidate and the agent land in different projects. Room names minted before the
change are unaffected: the random suffix holds no dash, so there was only ever
one dash to split on.

## Optional second-opinion tools

A learner running CodeTrial locally can choose Claude or Codex for a second
opinion. Both are off by default. The help grader can send Claude the grading
instructions, one interviewer turn, the candidate's reply, and the exercise
title and its private approach. Gemini provides the live voice turn and
handles a help grade when Claude cannot. Codex is used only for document
judgments with closed response schemas.

### Resume doctor and document snippets

The candidate pastes the job description into a text box and uploads the
resume as a one-page PDF; both are read in the browser. The Resume doctor
shows the local checks as soon as a resume opens. It judges a resume by American English
conventions, in its local rules and in the model review alike; the snippets
read other languages. It reports unknown section order as
unassessed and lets the candidate choose their group when the full-time dates
are ambiguous.

The optional model buttons disclose their recipients before sending. A JD
snippet request sends its requirement items. A resume snippet request sends
items from Work Experience, Projects, and Awards. Resume doctor sends items
needed for wording and achievement checks and eligible unfamiliar section
headings. Contact details, wherever they appear, and Technical Skills remain
in the browser. Each
request carries item IDs, section kinds, and text from one document. The
response contains IDs and fixed finding codes for the browser to render.

The CodeTrial server uses Google Gemini by default. A local Linux installation
may first send items to Anthropic Claude or OpenAI Codex under the learner's
own login. Gemini handles the request if the local runner cannot return a
valid judgment. The pasted job description, the resume file and the
findings are held in the browser tab. CodeTrial stores only snippets selected for interview startup, in session
storage. It logs response categories and usage metadata.

The server builds one runner from the first configuration that asks for it
and logs whether it is available. Both tools require a pinned model in
`CODETRIAL_SECOND_OPINION_MODEL` and Linux bubblewrap (`bwrap`) on the search
path. Use these tools only for your own local interviews. Anthropic's
subscription terms rule out using one person's login for other learners.

### Automatic selection

Set `CODETRIAL_SECOND_OPINION=auto` to check the server's `PATH` for
`claude`, `codex`, and `agy` on the first eligible request. An unset setting,
an empty value, or `off` disables discovery. An explicit provider checks
only that provider.

Auto logs a result for each CLI. Claude and Codex qualify when the executable,
bubblewrap, pinned model setting, provider-specific configuration and local
login files are present and the sandboxed version probe succeeds. Each
version probe gets up to three seconds within its configured timeout. Discovery
sends no interview text. Model access and account validity are checked when
the selected CLI runs.

Exactly one eligible CLI becomes the runner for the process. If none qualify,
or several qualify, requests use Gemini. When several qualify, set the provider
explicitly and restart the server to choose the account that receives the
excerpt. Restart after changing the installation or configuration to repeat
discovery.

CodeTrial detects the `agy` executable and reports `agy adapter unavailable`.
Its print mode and JSON schema flags support structured responses, but CodeTrial
has no verified login and tool isolation adapter for it. Its presence alone
does not make a selection ambiguous.

### Claude

Set `CODETRIAL_SECOND_OPINION=claude` and sign in with `claude` on the
server account. The tool stores `.credentials.json` in `CLAUDE_CONFIG_DIR`
when set, or in `~/.claude` by default. CodeTrial requires version 2.1.299
or later. The first call checks the version inside the boundary within its
deadline. A later call retries an incomplete check. Replacing the binary
after a successful check makes the runner unavailable until server restart. A replacement in the instant between that
check and the boundary opening the binary is not caught: it needs write
access to the learner's own `claude` binary. Without the login, the model, the tool, a version it can read as
recent enough, or `bwrap`, the second opinion is unavailable and its caller
falls back. Anthropic's terms let no other
program read or relay a Claude login's session tokens, so CodeTrial never
reads them: the unmodified tool signs in itself, from its own directory, bound
into the boundary where it reads and renews its credentials as it always
does. The tool runs in safe mode (`CLAUDE_CODE_SAFE_MODE`), which keeps the
login but not that directory's `CLAUDE.md`, memory, skills, agents or
plugins, so they cannot steer a judgment. It still writes its own session and
telemetry files there, and a call ended mid-renewal (its deadline kills it)
could leave the login to be signed in again. Renewals by calls running at once and by the learner's own `claude` are serialized by the tool's own lock in that directory. It is unavailable while `CLAUDE_SECURESTORAGE_CONFIG_DIR` is set, or
`CLAUDE_CONFIG_DIR` is set but empty, since either could sign in another
account. CodeTrial also refuses a profile that contains the home or the
server's working directory, overlaps the active provider config directory, or
contains the target of a symlinked primary config file.

The tool runs with `--no-session-persistence`. Its working directory and home
are a tmpfs that ends with the call. Its own bookkeeping files land in its
profile directory.

Each Claude call uses the following restrictions.

- Flags: no tools (`--tools ""`), no MCP servers, settings or slash commands, a
  pinned model and a spend cap. Not `--bare`, which reads auth only from a key
  and never a login. With no tools there is nothing for a turn to call, so it
  answers once. `--permission-mode plan` is not used: it still allows reads
  anywhere.
- Environment: empty but for `PATH`, `HOME` and `TMPDIR` (the working
  directory), `LANG`, `CLAUDE_CODE_SAFE_MODE`, and
  `CLAUDE_CODE_DISABLE_FILE_MENTIONS`, which stops the
  tool from reading a file named in the prompt into it, since the prompt
  carries candidate text and the credentials are in reach. No Gemini or
  LiveKit credential is inherited.
- Boundary: `bwrap` with every namespace but the network unshared. The tool
  sees the system's libraries and commands (`/lib`, `/lib64`, `/bin`,
  `/usr/lib`, `/usr/bin`), public CA certificates and name resolution, its own
  binary (the path the installed link resolved to when the server started,
  bound at one fixed path), an empty tmpfs as its home, and its own directory
  as that home's `.claude`, which it may write, since it renews its login
  there: no checkout, no rest of the real home, no project instruction files,
  no `config/`, no `/usr/local`, no `/etc/ssl/private`, no other installed
  version and no other host directory it can write to. Settings and hooks from
  that directory are not loaded (`--setting-sources ""`); managed policies an
  organization delivers from its servers still apply, while file-delivered
  ones under `/etc/claude-code` are not bound. That is why the tool never runs
  outside the boundary.
- Limits: one deadline covers writing the prompt, the run and reading the
  reply; at it the process group is killed. Output past 64 KiB ends the call
  at once.

### Codex

Set `CODETRIAL_SECOND_OPINION=codex` and choose a model available to your
ChatGPT account in `CODETRIAL_SECOND_OPINION_MODEL`. Use Codex CLI **0.173.0**.
The runner checks the exact version because it uses the experimental native
`codex app-server` protocol. Leave `CODETRIAL_SECOND_OPINION_MAX_USD` unset.
Codex has no per-call dollar limit and the runner refuses an explicit cap.

Use two fresh directories outside the checkout and the server configuration
directory. The login home holds Codex's ordinary setup files. Only the
dedicated credential directory is made available to the runner. From the
account that will run CodeTrial, create the directories and sign in to
ChatGPT using the native CLI.

```sh
umask 077
login_dir="$HOME/.local/share/codetrial-codex-login"
auth_dir="$HOME/.local/share/codetrial-codex-auth"
install -d -m 700 "$login_dir" "$auth_dir"
ln -s "$auth_dir/auth.json" "$login_dir/auth.json"
ln -s "$auth_dir/auth.lock" "$login_dir/auth.lock"
CODEX_HOME="$login_dir" codex -c 'cli_auth_credentials_store="file"' login
```

The symlinks let the CLI create its credentials and use the same locks during
sign-in and renewal. Set
`CODETRIAL_CODEX_HOME` to the absolute path of the **credential directory**
(`$auth_dir` in this example). Keep the login home separate for future
sign-ins. The store is reserved for `auth.json` and the CLI's lock files
(`auth.json.lock` and `auth.lock`). CodeTrial uses filesystem metadata to
check the store. The native tool reads and renews the login itself.

For each document judgment CodeTrial starts an ephemeral app-server thread in bubblewrap.
The model receives one text turn and an output schema. The thread has no
execution environments or client-supplied tools. The runner disables web
search, apps, plugins, hooks, image generation and subagents. Before a
document judgment, the sandboxed CLI reports its effective feature flags. An
enabled flag outside the pinned allowlist refuses the CLI run. Flags that
remain enabled in the pinned binary can provide no shell or file tools to a
thread configured with no execution environment. Two tools cannot be switched
off: `unified_exec` still reports enabled after `--disable unified_exec`, and
`apply_patch` has no flag of its own. Both need an execution environment, and
the sandbox is read-only. `update_plan` is turned off through its own
setting. The checkout,
server configuration and ordinary Codex home stay outside the boundary.
An ephemeral thread limits local conversation storage. Provider-side retention
is governed by the account.

Both runners share the host network. Bubblewrap allows the CLI to reach
its provider and also allows connections to other hosts. Neither runner
receives the full transcript, audio or recordings. One deadline covers
startup, the request and the reply, with a 64 KiB output ceiling. The runner rejects incomplete prompt writes and
replies missing fields required anywhere in the schema. A verdict is an
unsupported note until its check meets the documented floor. See the [observable delivery
policy](observable-delivery-policy.md) and [recording contract](recording-contract.md).
