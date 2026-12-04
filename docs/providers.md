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
credential takes effect after restarting the server.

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

The `claude` command-line tool can give a second opinion on a judgment the
interviewer's own model makes, such as whether a candidate's complexity claim
holds. Gemini stays the default and the only model the live voice turn uses;
every behavior works, and the gate passes, without it. Its one caller so far
is the help grade (`src/livekit/help_grade.rs`): when the runner is on, each
grade goes to it first, with the grader's instruction and the graded turn, and
only a grade the runner fails to give, or gives in no readable form, goes to
the report model. The process
builds one runner from the first configuration that asks for it and says once,
in one line, whether it is on or why it is unavailable.

CodeTrial holds an API key for no model but Gemini, which has a free tier, so
the tool runs on the learner's own `claude` login, for a learner running
CodeTrial locally: Anthropic's terms do not allow one person's subscription to
carry other people's requests, so a hosted deployment must leave it off. It is
off unless `CODETRIAL_SECOND_OPINION=claude`, and it also needs
`CODETRIAL_SECOND_OPINION_MODEL`, a pinned model name, a `claude` login on the
server's account (`.credentials.json` in `CLAUDE_CONFIG_DIR` when set, else in
`~/.claude`; run `claude` once to sign in), `bwrap` (bubblewrap) on the
search path, and a `claude` at version 2.1.299 or later, read inside the boundary on the
first call, within that call's own time limit, and read again after a check
that failed to finish; a binary replaced since a version was read runs no
call until the server restarts. A replacement in the instant between that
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
account, and when that directory holds the home or the server's working
directory, which binding it read-write would expose.

`CODETRIAL_SECOND_OPINION=codex` is refused. Codex has no switch to turn its
tools off, and its read-only tools can read the credential it logs in with
wherever that credential sits, so the credential could end up in a reply.

What is sent: only the excerpt one judgment needs (a claim, a code excerpt or
one interviewer turn; for the help grade, the graded turn, the candidate's
reply to it, the exercise's title and its private approach), never the whole
transcript, audio or recordings, so
[the recording contract](recording-contract.md) is untouched. To whom and who
pays: Anthropic, under the learner's own Claude plan. No conversation
persists: the tool runs with `--no-session-persistence`, and its working
directory, which is also its home, is a tmpfs inside the boundary that ends
with the call; only its own bookkeeping files land in its directory. A verdict is an
unsupported note under the
[observable delivery policy](observable-delivery-policy.md) until the check
that uses it has met its documented floor. A reply missing a field the schema
requires, at any depth, is refused, and so is a reply to a prompt that could
not be written to the tool whole.

Each call runs with least privilege:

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

The gap: `bwrap` shares the network, so the tool could reach hosts other than
its provider. It is meant for a learner running CodeTrial locally on their own
login, whose own excerpts it sends; a hosted deployment leaves it off.
