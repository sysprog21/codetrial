# Provider cost and degradation controls

What one interview costs upstream, what bounds it when a provider misbehaves,
and what the candidate sees when it does.

## Token optimization evidence

The measured reduction depends on which part of the workload is counted.
Repair-input savings do not imply the same reduction over an interview, and a
lower-cost session that loses candidate evidence is not a passing optimization.
The detailed experiments below retain both successful measurements and rejected
variants.

| Change or comparison | Measured result | Decision and scope |
| --- | --- | --- |
| Remove JSON whitespace outside strings in repair contents | 16,364 to 13,649 tokens over seven actual tokenizer calls; 16.59% fewer | Meaning-preserving repair-content reduction; not whole-request or session savings. Malformed and oversized inputs retain the previous fallback. |
| Compact tool and phase-enum setup | 39 plus 18 fewer tokens in matched setup cohorts | Small startup reduction; not a material full-session estimate. |
| Completed-coding silence backoff | After the first check, successful nudges in one quiet episode are spaced 60, 120, 240, then 480 seconds | Scheduler change; no measured Gemini token saving. Actual savings require a passing matched native comparison. |
| Longer first report attempt | One request versus two in a matched local fixture with a 22-second initial response | Isolated prototype; same canonical fixture delivered. No measured Gemini-token savings; retry checks and deadline-aware alternative pending. |
| Configured 12,000/6,000 window with editor recovery | 237,229 versus 256,846 observed tokens; 7.64% fewer in one full eleven-stage pair | The default control failed currentness and recall. This is not equivalent-passing-pair evidence or a general recommendation. |
| Supported whiteboard recall/report repair with that window | Candidate 310,036 observed tokens; control at least 455,460 plus unknown failed-call usage | Both failed recall; the control also failed report delivery. Rejected as adoption evidence; no savings estimate. |
| Historical-image prototype with 12,000/6,000 window | At least 82,978 tokens through four stages, plus four failed phase requests with unknown usage | Stopped for a missing required current-board read. No full-session comparison or savings estimate. |
| Report evidence indices instead of canonical evidence objects | 51,427 versus 33,055 observed tokens in the bounded HTTP comparison | Rejected: extra repairs increased observed usage by 55.58% and grounding still failed. |

## What an interview spends

Each admitted interview spends one LiveKit and Gemini live-session open, plus
one open per Gemini socket close it survives. Gemini caps a single connection at
around ten minutes, so a long interview spends several on its normal path. A
`GoAway` moves to a replacement before that close, at the first moment nothing
is lost by it: no reply generating, no reply awaited, and nothing left in the
LiveKit playout queue. A candidate talking over the queued reply is such a
moment, so the advisory is spent then rather than held for a turn boundary that
Gemini will not send. The replacement resumes the same conversation when the
server issued a handle; if the handle is unavailable or refused, the restart is
logged as degraded and is grounded from the bounded local transcript tail,
editor, round and evidence state instead. A resumed socket replaced
within a minute of opening is rebuilt locally on the next attempt, even if it
answered once before failing; one that stayed up longer did not fail at its
checkpoint, whatever it owed when it was replaced. Resumption stays disabled
through that failure run until completed output or a socket that stays up past
a minute proves recovery; these cold opens consume the same restart budget. The
reply to a recovery briefing is not that proof, whether the briefing went out
at once or was held for the end of a thinking hold: every replacement asks for
one, so a run of sockets that each answer their briefing and die still ends the
interview.

Before the interview timer starts, one bounded Live generation verifies that
the configured model can answer, not merely accept setup. The opening greeting
is that request on the interview's own socket; there is no separate paid probe
turn. The initial socket open retains its bounded cold-open retry and key
failover policy; those attempts send setup, not a readiness generation. One
difference: a quota cooldown that cannot end inside the first open's 30-second
budget fails the start at once with its quota cause, rather than waiting out a
timeout that would report the provider as unavailable. A rotation in which
every key was rejected reports that rejection, not an empty rotation. Once
setup succeeds, the greeting is sent once and a failed or silent generation
is not retried. Connect and setup retain their existing limits, and
`CODETRIAL_GEMINI_FIRST_OUTPUT_S` bounds the greeting send and wait for the
first model output, floored at `DEFAULT_GEMINI_FIRST_OUTPUT_S` (10 seconds)
and capped by the reply timeout. A shorter setting still makes ordinary
post-startup recovery more eager, but cannot end startup before 10 seconds. A
silent startup fails without replacing the socket or repeating the greeting;
the recovery policy below applies only after readiness. Keepalive pings and
candidate media continue during that wait, without another explicit generation
request, so a slow first output cannot overflow the microphone's setup queue.
Candidate departure during startup does not cancel the opening: startup keeps
its original output deadline and queues the departure and any return for the
interview loop's normal presence grace. Room disconnection still cancels startup,
closes the Live session and releases the task's capacity slot without waiting for
the output deadline. Other room events remain queued for the interview loop.
Nonempty audio, model text, output transcription, or a nonempty tool-call batch counts; input
transcription, voice activity, usage, empty output and turn completion alone
do not. The private clock travels as non-generating context before the opening
turn; it does not add another generation request.

Gemini events observed by the probe retain their original receive timestamps
and are preserved, in order, for the normal room loop, with the event queue's
bound also applied to that startup buffer. Room events received meanwhile are
kept in receive order too; the opening's time limit bounds them, and the ready
publication that follows bounds what it collects by count. Only observed usage is logged on failure;
no observation does not mean the request was free.
If End overtakes that replay, buffered candidate speech enters the assessment
before it is frozen, retaining its turn boundaries. Those input events are
consumed once; output and usage retain their normal replay order and receive
times. This does not wait for more transcription or request another generation.
If candidate-input forwarding fails or the outer startup deadline cancels it,
qualifying output received strictly before that original deadline can still
establish readiness at its original receive time. Settlement checks the bounded
queue and already-visible reader observation without waiting, extending the
deadline or generating again; setup, usage and completion alone do not qualify.
Preceding candidate evidence, output and usage keep their original order and
timestamps, even if the output itself is waiting for queue space. The reader
publishes its first qualifying observation after queuing preceding events and
before queuing the output. Settlement snapshots it before inspecting the queue;
the observation itself does not consume or duplicate events or usage.
Reception or decoding before publication is insufficient: settlement does not
wait for an unpublished observation or reader progress. An aborted or ended
reader cannot supply metadata-only evidence for output it may no longer enqueue;
already-queued output remains eligible. Output at or after the original deadline
never qualifies, regardless of publication or insertion time.

If a cancelled microphone write already handed its frame to the sink,
successful rescue clears the media-buffer copy so the next write flushes
without resending it. An unqueued frame or an explicit write failure retains
the buffered audio. Socket recovery and buffered output and accounting retain
their normal runtime handling.
The server clock and hard deadline begin at the qualifying output's original
receive time, including when a successful microphone write delays the probe's
dequeue. Normal success and input-write rescue use that same clock. Readiness carries
that original start time as `startedAt` (Unix epoch milliseconds) and its monotonic
age as `elapsedMs`. The browser derives a local start from the age, never by
subtracting the server's wall clock from its own. A replay computes the age again
from the same original start, so skew cannot grant or remove interview time.
Transport delay is not measured by this one-way notice. It retains an early
readiness notice while publishing tracks or starting recording. Recording is still
requested after joining the room, not delayed until the greeting is heard.
Its response does not block readiness or startup-failure cleanup. Recording
status remains independent of the readiness outcome, since the server may have
started recording before the opening failed.

After successful output, the ready notice has its own 15-second publication
limit, separate from the best-effort reconnect notice. The bounded cold open,
maximum opening generation, ready publication and failure cleanup fit within
the browser's 180-second readiness wait with headroom for other startup work.
That wait is counted from the room join, where the agent's own startup budget
starts too, so consent, the token request and the join itself do not spend it.
A rejected or timed-out ready publication closes the session and accounts for
observed usage once, without repeating the greeting. It reports `delivery`,
not provider silence: the interviewer answered but its confirmation could not
be delivered. Room and candidate setup still retain their independent limits.

While that publication is pending, room events continue to receive application
observation timestamps and join the existing deferred prefix in receiver order.
Runtime replay retains those times; its presence watchdog projects the whole
prefix before deciding that an absence expired. A return strictly before the
original 90-second grace deadline remains timely even if publication completes
after it. A return exactly at the deadline or later cannot revive the absence,
and duplicate departures do not restart it. Collection runs under the same
publication timeout, without running event handlers or generating another turn.
It refuses to add an event once the retained prefix reaches 256 events, failing
locally as `delivery` rather than growing another unbounded queue. Room
disconnection or receiver closure cancels publication and uses startup cleanup
without trying to send a failure notice into the closed room. Other room events
retain their normal runtime handling; cancellation leaves ownership with the
opening task and starts no detached collector.

Startup outcomes use the existing `interviewer_state` control topic with
`startup: "ready"` or `startup: "failed"`, and `reconnecting: false`. A failure
can carry a classified `reason`: `quota`, `billing`, `credentials`, `refused`, or
the local ready-publication failure `delivery`.
Only a provider response identifies quota, billing, credential or refusal causes;
provider timeout, 1011, 503, and an unexplained close use `unavailable`.
The browser uses fixed wording through the
existing degraded-start banner, not raw provider text or a second notification
channel. A missing notice or a disconnected room also ends its finite startup
wait without starting the timer. Replacement notices contain no startup field
and cannot restart the clock.

Only the pinned interviewer can settle browser startup. Before leaving after a
failure, the agent waits for the candidate's `startup_received` control receipt,
whose `deliveryId` hashes the exact failure packet bytes. Publication and receipt
share the existing one-second notice budget; the notice is not retransmitted.
The browser retains the classified failure immediately and gives its receipt a
bounded chance to leave before cleanup. This keeps the agent identifiable while
the packet is delivered: LiveKit removes a departed sender from its roster, so a
packet arriving afterwards has no participant. Such unattributed notices cannot
settle startup. An unexpected departure without an identified notice ends with
the generic unavailable guidance instead of guessing a quota or billing cause.
A classified failure or readiness timeout interrupts outstanding room/media and
integrity publication waits. Capture stops immediately; disconnect only waits
for the bounded receipt flush. Late publication results cannot replace the
diagnosis, publish more tracks or restart monitoring. A ready notice still waits
for publication to finish before the browser starts the interview.
An agent departure ends the wait only when no agent remains in the room, including
departures before identity binding. Removing a duplicate does not settle readiness.
Keeping the wait open does not adopt another participant as the pinned interviewer
or report sender.

The browser distinguishes a last-agent departure from the SDK's full-reconnect
roster teardown. The SDK emits those departures before changing its room state,
so startup checks the resulting state after that synchronous transition. A room
that is reconnecting retains the same readiness wait and original deadline;
successful reconnection can still deliver ready, while a terminal room
disconnect or the original deadline still ends startup. Post-startup departure
handling keeps its normal behavior.

Reliable data packets are not retained for an absent candidate. A candidate
return within the existing presence grace re-announces successful readiness to
that candidate with the same `startedAt`. While startup is pending, the browser
also sends one `startup_sync` control query on SDK `Reconnected`, covering resume
without a new participant event and a return notice sent before the data channel
was usable. The room's authenticated candidate alone may query. The response is
best effort within the existing reconnect-notice budget; neither path repeats
the opening, changes its watchdog handoff, nor extends the startup wait or the
presence grace. A failed opening has no ready state to replay; an ended interview
or expired absence cannot replay it. Browser readiness settles once, and a
notice from an obsolete room or outside the live phase cannot revive it.
Deferred room events retain the monotonic time they were observed. Departure
starts the existing ninety-second grace then, not when startup replays it, and
duplicate departures do not renew it. A queued return is judged at its receive
time, so a timely return is not refused merely because readiness publication
was slow. The absence watch evaluates pending presence history without waiting
for unrelated queued work or applying its side effects early. A return at or
after the original deadline cannot clear an expired absence.

A deployment without a live session still offers timed offline practice as
before. That local clock is not granted after a joined session fails readiness.
Editable work is protected by the browser's leave warning independently of the
clock, including while awaiting readiness and during untimed offline practice.
End remains disabled during startup in Strict mode. Practice End
remains available and cancels a pending startup without requesting an agent report
or waiting for one. A local ungraded summary preserves work and cleanup releases
media, even if readiness arrived before media publication finished. Late startup
results cannot restart the interview or publish tracks from a late join.
Practice keeps editing and End available when startup fails; Strict keeps them
disabled and offers a return to the lobby or another media preflight
instead of promising offline
practice. A readiness result cannot start the clock after the page has moved
out of its live phase.

After startup, a candidate turn, required prompt, or tool continuation that
gets nothing back for 10 seconds, not even the end of a turn that chose silence,
replaces the socket even without a `GoAway`. This bounds sockets that stay open
without answering. `CODETRIAL_GEMINI_FIRST_OUTPUT_S` sets that deadline within
5 to 120 seconds, never above the reply timeout below, for a model whose replies
are slow to begin. The deadline waits while Gemini reports the candidate still
mid-turn. A prompt sent after such a reply waits its own full deadline, and when
Gemini cuts a stalled generation to take the prompt, the cut leaves the reply
owed rather than settled, since the candidate did not cause it. A generation
that has started and then stops producing output is given longer, 45 seconds,
since its next chunk may simply be slow; `CODETRIAL_GEMINI_REPLY_TIMEOUT_S`
sets that interval within 20 to 120 seconds. A recovery prompt, a replacement
socket's briefing or a same-socket reply check, is timed from its own request
and never given less than the default 10 seconds for its first output, so a
shorter `CODETRIAL_GEMINI_FIRST_OUTPUT_S` cannot cut one recovery straight into
the next. A superseding candidate turn or ordinary prompt uses the configured
deadline again. The `codetrial turn_timing` summaries record observed reply
waits, and [reply timing](turn-timing.md) defines their measurement boundaries
and unavailable observations; the [latency records](latency-observability.md)
break the server reply path into segments, including tool batches and output
queueing. A reply the watchdog replaces is paid for twice, so an endpoint whose
slow replies do arrive warrants a longer timeout. For recovery, a candidate
turn is timed from the last transcript fragment of it, and a fragment arriving
within two seconds of a turn that said something is taken as the lagging tail
of speech that turn already answered, so it owes nothing. The replacement,
resumed or cold, carries
the unanswered reply across and publishes the same reconnecting state. A reply
cut off mid-generation is owed too, and the replacement is told not to repeat
what was already said. Optional editor reviews accept silence; queued audio and
a thinking hold do not trigger this watchdog. Periodic nudges wait while a reply
is owed rather than replacing its debt. Until a socket has transcribed the
candidate, the first one and every replacement alike, the idle timers also count
the candidate's microphone level as speech, so a socket that is not hearing them
does not take their talking for silence and nudge them.

A close the interviewer asked for is not recovered either: it waits on the
tool acknowledgement, and if that never comes, or starts and then stops, the
interview closes once the acknowledgement has been silent for 20 seconds. A
close is held across a thinking hold and acted on once the hold ends. A
generation or tool continuation silent for 20 seconds when a hold cuts it off is
not waited on after the release, so the reply to the release is heard rather
than discarded, and if that generation does end later its ending is not taken as
the answer to the release.

A turn Gemini completes with no output settles what it owed. The socket has
answered, and the model may choose silence; the idle nudges, not the watchdog,
respond to a silence that goes on. The `codetrial silent_completion` line
names in `owed` what the silence answered: the candidate's turn, a required
or optional prompt, or a tool continuation. A report of the interviewer going
quiet can then be told apart from a stalled socket. A reply owed after a
thinking hold is not settled this way, so no line is written while one is
owed; it is asked for once the turn ends.

`GEMINI_RESTART_LIMIT` bounds a failing endpoint rather than a long interview.
It allows 8 opens in a row. A completed turn with output clears the run, unless
it answered a recovery briefing, and so
does replacing a socket that lived past a minute and owed nothing. A socket
replaced while it owed a reply never counts as healthy, however long it stayed
connected and whether the watchdog, a `GoAway` or the server closed it, so
repeated unanswered recovery briefings exhaust the budget. Exhausting it, or
failing to open a replacement socket for any reason but billing, ends the
interview with reason `interviewer_unavailable`: no goodbye is asked for, the
reconnecting notice is withdrawn, and the report is still written from the
session held so far. A first socket that cannot be opened at all still ends the
session before it starts, with no report. A project that cannot pay is not an
endpoint that may recover: a 402, or a close reason saying the prepaid credit is
depleted or billing is not enabled, takes that key off both the Live and the
report surface and is retried only on another configured key. With none left the
interview ends instead of spending the remaining opens, and its summary line says
`outcome=billing`. With the default base it ends at once, with no report, since
the report would need the same credit. With `CODETRIAL_GEMINI_REST_BASE` set,
the report calls carry no key and do not need that credit, so the interview ends
as an exhausted recovery does, and the report is still written.

Every Live turn is billed on the whole context it runs in, retained audio and
images included, so what stays in the context costs again on every later turn.
Candidate video, off by default, therefore sends one frame in five seconds and
asks for the low media resolution; the camera is there for presence, and the
code reaches the model as text. On `gemini-3.1-flash-live-preview` the default
turn coverage is `TURN_INCLUDES_AUDIO_ACTIVITY_AND_ALL_VIDEO`, so every frame
also counts toward the turn. Outside candidate speech, judged from the
microphone's own voice level on every frame or from provider speech detection,
each Live socket therefore receives one presence frame and no more; during speech frames keep the
five-second interval. Board images take their own path and are unaffected.

There is no text-only interviewer. Every conversational Live model refuses
`responseModalities: ["TEXT"]` with close code 1007, as tried on 2026-10-26
against each model a key lists for `bidiGenerateContent`, so dropping the spoken
reply is not a setting of the Live session. A text interviewer would be a
per-turn `generateContent` path outside it, which would have to rebuild the
endpointing, barge-in and resumption that `src/livekit.rs` relies on, and its
saving is unmeasured: the candidate's audio is still sent, and such a path
resends the context and tool declarations every turn. What an interview spends
is bounded instead by the ceiling in [interview length](interview-length.md)
and the deadline the agent holds, and the notice before Start says who pays.
This is revisited when a Live model accepts a text reply, or when a matched
comparison measures a per-turn path spending less for the same interview.

Coding example drawings are opt-in in the lobby and disabled by default.
The choice is carried in signed token metadata and applies to the Live tool
declarations, instructions, interim and final report policy, and board stream
acceptance. Disabled coding sessions carry none of that drawing prompt or tool
overhead and refuse board streams. The drawing offers pen, eraser, text labels,
line, rectangle and ellipse tools, undo and clear. Each completed shape is one
ordinary stroke. Redo is not offered. The browser syncs JPEGs to the server's
bounded board cache; these local edits do not enter Gemini Live. Coding camera
frames keep the presence policy above. Only a `read_board` call sends the latest
example JPEG through realtime image input before its JSON tool response. The
interviewer calls it when the candidate refers to the drawing, never for an
unreferenced sketch. Changes, drawing handovers and reconnects send zero example
images to Gemini; each tool batch requesting a drawing sends at most one current
JPEG.
A read waits at most 100 ms for pending local streams. Offline browsers retain
edits without repeated JPEG encoding and sync them on reconnect. After an
explicit read, the image remains in the live context and is billed on later
turns; auxiliary drawings are excluded from final report requests.
Coding and communication retain their original rubric and conversation evidence;
there is no drawing-related credit or deduction. The report must not infer
understanding from an image or the interviewer's account of one, including
rolling notes that paraphrase visual observations as an explanation. References
to drawings in assessment feedback enter the existing bounded repair loop;
the same guard applies to a salvaged response. If repairs repeat those words,
salvage removes the visual sentences, replacing fully removed schema-required
feedback with an omission note and keeping linked practice text consistent.
Scores and decisions remain unchanged; unrelated invalid fields are not repaired. The final image is displayed
separately as a session artifact. This changes no call budget and no Whiteboard
scoring rule.
Whiteboard mode keeps its existing image input with camera forwarding disabled
from the start.

Coding drawing activity restarts the browser's turn ring using the published
speech silence window. New ink or concurrent speech resets the countdown;
after silence, the page waits at most two seconds to share the visible drawing
and sends one explicit drawing yield. A failed upload still yields, and new
activity, thinking time or a disconnected interviewer cancels a yield that is
waiting on the upload. A drawing-only yield requests a brief response even
without an audio turn; it does not send an image. With a spoken turn still open,
the note is delivered as context and the audio turn is ended, allowing the
existing reply fallback to recover silence instead of asking for two replies.
Drawings still grant no assessment evidence. Whiteboard turn taking is
unchanged.

Final reporting has a shared hard budget of five Gemini HTTP calls across
initial generation, up to two semantic repairs, and transient retries. The
counter is consumed immediately before the network request. Authentication
failures, bad models, malformed responses, and other permanent failures get no
transport retry.

After transient transport exhaustion, the overall report deadline, or a report
still refused when its repairs ran out, the connected candidate may request one
regeneration after a 30-second cooldown, or for quota exhaustion until the first
configured key leaves its cooldown, at most 60 seconds; a sole key waits the
whole 60, and a usable backup only the 30. A repair call that fails after a
refusal is judged by its own failure like any other call, so a rejected
credential still offers nothing. A repair that transient retries left no call
for is not a failed call: the report is still refused, and offered as one. A missed deadline and a refused report ask the
key rotation the same question,
and so does an accepted request, so keys another interview sent back to quota during the wait
answer `early` rather than spend the regeneration on a call that cannot start. It
reuses the frozen assessment, has its own five-call pool and 125-second
deadline, and therefore bounds final reporting at ten HTTP calls per interview.
With `CODETRIAL_GEMINI_REST_BASE` set to anything but Google, each call gets 45
seconds instead of 20 and each deadline 250 seconds instead of 125.
Report calls are seeded, so with the first seed the frozen prompt answers a
regeneration exactly as it answered the first time. When the first generation
had an answer refused, whether it then ran out of repairs, lost its repair call
or missed the deadline, the regeneration samples with a second fixed seed; one
that never had an answer refused keeps the first. The offer names its cause,
`schema` when an answer was refused and `unavailable` otherwise, so the page
does not call a refusal a passing outage.
Successful or salvaged reports cannot be regenerated. A rejected credential
never qualifies on its own; an available or quota-limited backup may still
offer recovery, regardless of which credential failed last. An already
exhausted quota rotation also qualifies, including when another interview
exhausted it. The offer expires after five minutes and the agent leaving ends
it. A candidate who leaves has 30 seconds to rejoin under the same identity,
which is how a full LiveKit reconnect looks, and a regeneration under way keeps
running through it and is published once they are back. One who rejoins
before acknowledging the provisional report gets it again, since the drop may
have lost it; a candidate already gone when the interview ends gets the failure
at once with no window. The
Live session is closed while the report, or the provisional report when a
window opens, is being delivered. While the offer is open the agent
answers each request on the control topic, `report_retry` with status
`accepted` or `early` (with the seconds still to wait, which does not spend the
regeneration), and announces `closed` at expiry or when no key can ever answer;
a duplicate request during
regeneration gets no answer. The browser waits at most 175 seconds, 125 more
with a non-default base, from its request or the acceptance, whichever came
last. This covers the configured generation deadline, one final rejoin grace
and every delivery attempt. This browser bound does not bound arbitrary SDK
publish or host scheduling stalls.
The terminal failure determines eligibility, so a transient burst followed by
a schema failure regenerates as a schema failure. Reloads and process
restarts cannot recover the inputs.

Every report packet, provisional, regenerated or final, is delivered the same
way. The agent publishes those same bytes at most three times, each with a
five-second publication and receipt window, without another Gemini call. The
Live session closes beside the first delivery, so retries spend no Live time.
Each delivery keeps the room open for at most fifteen extra seconds and stops
waiting when the candidate leaves or the room disconnects. A candidate receipt
names the SHA-256 digest of the packet bytes. Missing receipts mean delivery is
unconfirmed, not that the candidate received no report; only publication
attempts that all fail or time out produce `report_delivery_failed`.

Quiet-pause interim reviews use that same report model and quota. A review is
eligible after 8 seconds of candidate quiet and 150 seconds from interview start,
no more often than every 150 seconds, and only after six new candidate turns;
none starts once the interviewer has asked to close or the planned time would
run out before the call returned, and a review whose editor has not changed
since the last one is told so instead of being sent it again.
Before the cap, a 90-minute
interview can make at most 36 such calls; shorter interviews cannot exceed that
rate. `CODETRIAL_MAX_INTERIM_REVIEWS` defaults to 6, accepts `0` to disable
the reviews, and is capped at 72. This is a quota guard, not a completeness
limit: the final report still receives the complete transcript and editor state.

The help grade, off unless `CODETRIAL_MAX_TURN_MONITOR_CALLS` is set, spends at
most that many calls an interview, never more than 12, on the same report model
and keys, one at a time on the watch tick. It reads one interviewer turn the
candidate has replied to, once an example, an approach or a candidate edit is
on record. It skips unvoiced and cut lines and waits for queued audio to play.
A question, a new technique or a statement of at least eight words qualifies.
It reads up to six lines before the turn in 3 KiB and the problem's
private approach, and answers in JSON with no thinking budget. A failed call
records nothing and is not retried; the grade is logged as `help_grade:`. A
grade whose line was cut while it was in flight is
logged with `delivery=uncertain` and claims no unlogged help; any other
grade reads `delivery=unmarked`, which is no proof the line was heard. A turn
graded strong help (level 1 or 2) with no hint recorded around it is owed
one private note to the interviewer (counted as `detected=` once sent), sent on a later
tick as Live context that asks for no reply, so it adds a few hundred bytes to
the Live input and no generation; a failed send keeps it, and it is dropped
once a hint is recorded after its grade started, the turn was cut or never
voiced, six transcript lines follow it, or the interview ends.

The phase judge, which records the interview's steps from the candidate's own
words and editor, uses the same report model and keys. At a typed editor it is
their only recorder, since the interviewer has no evidence tool there. Every
judgment needs a candidate turn or editor it has not read, or the window of a
call that failed, and a step it records still open: Repeat, Example and
Algorithm until Coding is recorded, and at a typed editor after it while a step
about the code is, Coding and Optimizations while there is code, and at a typed
editor Test while nothing can run the written code and the STAR steps once the
behavioral round has opened, read from where it opened. On the watch
tick one starts once the candidate has been quiet and not typing for 2 seconds,
no more often than every 6 seconds, or every 30 seconds when only the editor
changed; typing pauses every few seconds while Coding is open, so editor-only
judgments also take at most 12 of the calls. The end and a held round
transition may start one sooner: the end waits at most 5 seconds in all for its
judgments, and a round transition is held at most 5 seconds while the room
keeps running. Both share the ceiling of 48 calls per interview, of which a
coding round at a typed editor leaves 8 for a behavioral round still to come.
Each reads at most 6 KiB of transcript tail and 6 KiB of editor, and while
Algorithm is open, the problem's two to four probes (under 1 KiB for each
problem that has them today; a criterion's length is not capped). A rate limit on
a judgment does not cool the key, so the judge cannot leave the final report
without one, and neither does a rate limit on a peer transcription, which
shares the report keys with the interviews running beside it.

A local learner can send a help grade to Claude and a document judgment to
Claude or Codex using `CODETRIAL_SECOND_OPINION`. Second opinions are off by
default. Auto checks Claude, Codex and agy without a model call and selects a
provider only when exactly one qualifies. The initial version probes add up to
three seconds per configured backend before the first eligible request. Each
call draws on the learner's own Claude or ChatGPT account. Both have a hard
time limit (`CODETRIAL_SECOND_OPINION_TIMEOUT_S`, default 30 seconds, maximum
120) and a 64 KiB output limit. See [second-opinion setup and data
handling](providers.md#optional-second-opinion-tools).

Claude also accepts a dollar cap (`CODETRIAL_SECOND_OPINION_MAX_USD`,
default 0.10, passed as `--max-budget-usd`). Claude checks what the call has
already spent, so the request that crosses the cap completes and is billed.
Its structured-output mode may retry an invalid reply. Codex has no per-call
dollar cap. Setting `CODETRIAL_SECOND_OPINION_MAX_USD` makes the Codex runner
unavailable. The time and output limits do not guarantee a maximum charge.

The document endpoints accept a 32 KiB JSON body and allow eight requests
per client per minute. They admit the callers an interview admits (a
signed-in account, verified where the server records, or a guest where guests
may start an interview), and a refused caller spends none of that rate. They issue one judgment for a button press, with at
most one Gemini repair using a fixed validation code. A JD snippet request
sends that JD's requirement items; a resume snippet request sends Work
Experience, Projects and Awards items; the Resume doctor sends the items its
wording and achievement checks read and unfamiliar section headings. Contact
details and Technical Skills stay in the browser, and a JD and a resume never
share a request ([providers](providers.md#resume-doctor-and-document-snippets)).
The items go to the selected CLI reader first, then to Gemini when that reader
refuses or fails, so one press can reach both.
Gemini quota refusals from document calls do not cool report keys. The
document runner starts only while the local dispatcher is idle and has one
slot of its own, so an overlapping start still has the full help-grade
allowance. The browser keeps the local results when a model call fails.

At most `CODETRIAL_MAX_CONCURRENT_SECOND_OPINIONS` (default
2, at most 16) help grades run at once across the process. A call past that
limit returns to Gemini immediately. A setting out of its range makes the
second opinion unavailable rather than falling back to the default. With Claude selected, the grader tries
it first and uses Gemini on failure or an unreadable grade. With Codex
selected, the help grade goes directly to Gemini. Both share one of the help grade's
`CODETRIAL_MAX_TURN_MONITOR_CALLS` slots, so a grade the runner gives costs no
Gemini call, and one it fails can cost both. A grade still running when the
room closes runs until its own deadline. On first use the process logs whether
the configured runner is on (`second_opinion: on`) or why it is unavailable
(`second_opinion: unavailable reason=`). Auto also logs eligibility for each
CLI. A grade that falls back logs `help_grade: cli fallback reason=`.

## Candidate absence and room lifetime

The agent ends an interview whose candidate has been gone for 90 seconds
(`CANDIDATE_ABSENCE_LIMIT`), checked on the 2-second watch tick, on top of
LiveKit's own reconnect window. That limit only holds if the room is still
there. LiveKit closes a room `departure_timeout` seconds after its last
non-agent participant leaves, and the agent is a dependent participant that
does not hold a room open. A room LiveKit creates on first join gets the
default of 20 seconds, so an agent-only room closed with `RoomClosed` shortly
after the candidate left and the interview ended with no report, well inside
the grace.

`/api/token` therefore creates the room itself, with RoomService `CreateRoom`,
before the agent is dispatched and before the token is returned, so neither
the agent nor the candidate can create it with the default first. The request
is `{"name": room, "empty_timeout": 330, "departure_timeout": 100}`. The
departure timeout is derived from the absence limit plus one watch tick plus
an 8-second margin for LiveKit and the agent starting their clocks at slightly
different moments (rounded up to whole seconds); the empty timeout is the agent's wait for a
candidate (`CANDIDATE_JOIN_LIMIT`) plus a 30-second margin, because the room
is created before the agent connects and LiveKit counts an agent-only room as
empty, so the agent's own no-show deadline must fire first. Both timeouts are computed in
`livekit.rs` from those constants; tests pin the literal request body and that
the departure timeout stays at or above the limit plus a tick.

The call runs on the web server under a `roomCreate` token signed with the
project's secret, the same grant as room deletion, which is unchanged and still
owns cleanup. LiveKit answers a create for an existing room with that room, so
a repeat, or an `already_exists` or 409 answer, is a success; a pinned
development room that already exists keeps the timeouts it was made with. A
transport error, 429 or 5xx is retried once, each attempt bounded to 3 seconds
with a 250 ms pause, so the candidate waits at most about 6.3 seconds. Any
failure is logged with the room name and LiveKit's error (never a token) and
ignored: the interview starts and runs on LiveKit's default timeouts, which is
the previous behaviour, rather than failing a start over a cosmetic setting.
A start refused after the call (capacity, a report still finishing) leaves an
empty room that LiveKit removes after the empty timeout, and its create call
is made before the refusal is known, so refused requests under load still cost
one RoomService call each.

`provision_rooms` in the web configuration turns the call on; the binaries set
it and the test servers do not, so no test reaches LiveKit.

## Live recovery wait ownership

Recovery has a room-owned driver. Pending transport futures own their socket
and immutable bootstrap inputs; they do not own mutable interview state. While
prefix, notice, close, open, retry or commit work waits, the driver polls room
controls, participant presence, board snapshots and candidate media. It uses
the original interview deadline (selected duration plus 120 seconds), rather
than restarting a duration timer for each replacement. Manual end and deadline
cancel transport work before the existing ending route; absence expiry and room
disconnection leave without generating a report. Cleanup and reporting are
separate waits, so this does not establish an end-to-report latency bound.

| Wait and owner | Current local bound | Accounting and outcome |
| --- | --- | --- |
| Optional speech-prefix finalization, `livekit::recovery::Driver::prefix` | One buffered-audio write, one audio-end write, then a two-second event window. Each write has the five-second established-write limit; the first nonempty transcript may cause one additional five-second context write inside the window. At most 17 seconds of these waits, excluding scheduling and local processing. | The extra context counts as constructed input before send. Failure falls back to ordinary transport recovery; received usage remains separately drainable. |
| Prefix transcript application, `livekit::session::apply_recovery_transcript` | Synchronous state/evidence update and transcript enqueue; no additional model write. | Uses reader receipt time for the Thinking grace. Raw reply debt is retained for the fresh briefing; publication is handled by the transcript writer. |
| Initial reconnect notice, `livekit::replace_gemini_session` | No local timeout on `publish_control`. | Best effort on returned errors; room controls and the original deadline remain live during an unresolved publish. It spends no model call. |
| Retiring socket, `GeminiLiveSession::shutdown` | Writer close has a two-second timeout or is skipped when already gone. Reader abort is followed by a join with no separate timer. | Abort/join precedes the room's usage drain. A failed close does not prevent replacement or draining already-received usage. |
| One resumed or cold open, `gemini::live_session_with_keys` | Up to 15 seconds to connect, then one 15-second deadline shared by setup send and `setupComplete`. Credential selection can fail without opening a socket. | Resume is offered once, on its original credential; failure proceeds to cold recovery. A cold failure is classified before any retry. |
| Cold retry and notices, `livekit::retry_cold_open` | Ordinary backoff is two seconds. Its wait notice has a one-second limit overlapping that wait; a shorter remaining cooldown can therefore stretch to the notice limit; the subsequent attempt notice runs alongside the open and is joined before returning. | Each permitted retry is charged before its wait. Retryable failures consume the same consecutive restart budget as the initial replacement. |
| Exhausted quota rotation, `gemini::credentials` and `livekit::retry_cold_open` | Wait until the earliest eligible quota deadline, normally at most the remaining 60-second cooldown when selected. Other interviews can extend shared cooldowns before the next selection. | A quota-only exhausted rotation can wait under the restart budget. A sole key's quota failure uses the ordinary retry path. Invalid, refused and billing credentials do not become quota-only waits. |
| Replacement commit, `livekit::replace_gemini_session` | Reconnected notice has no local timeout. Briefing/listening context and a cold whiteboard resend use the five-second established-write limit per write. | Every successful setup is recorded before installation and advances the physical socket counter, including a socket later discarded on end. Prepared inputs settle only the editor/debt snapshots they carried. Newly received obligations are drained before installation. Failed briefing retains the required cold brief or reply debt. |
| Failure exit, `livekit::end_without_interviewer` | Clearing the reconnect notice has no local timeout. Ending can first settle phase judgment within a shared five-second result-wait window and apply its model update, then flush transcripts and settle final board evidence. Report generation has its own 125-second limit, 250 seconds with a non-default `CODETRIAL_GEMINI_REST_BASE`. Farewell, delivery and teardown are separate operations; that limit does not bound the whole ending. | Exhausted recovery reports from the evidence already held. With the default base, billing leaves without a report; those HTTP calls could not be paid for either. With a self-hosted base, which is sent no key, billing ends here too and the report is written. |
| Billing (default base) or absence leave, `livekit::leave_room` | `RoomLink::close` has no caller-supplied local timeout. | Ends the agent participant without a report; it does not delete the candidate's room. |

The consecutive restart limit is eight charges, not eight sockets over an
interview's lifetime. `take_restart_attempt` first clears the count for a
healthy-age socket, then charges the initial replacement. Watchdog failure or
an unfinished reply makes that age zero even for an old socket. One refused
resume and its first cold fallback share the initial charge; each additional
cold retry spends another charge before waiting. A credential-selection failure
can therefore consume a charge without producing a network connection.
Completed recovery scaffolding alone does not clear a failure run. The
resume-suppression and reply-progress rules above still decide real recovery.

For a fresh failure run with a resumable handle, there can be at most one
resume attempt and eight cold attempts, with seven retry waits. Without quota
waits, their connect/setup/backoff limits sum to
`30 + 8 * 30 + 7 * 2 = 284` seconds. With each retry wait bounded by a remaining
60-second quota cooldown instead, the corresponding conservative sum is
`30 + 8 * 30 + 7 * 60 = 690` seconds. Add up to two seconds for the old writer
close and, on the speech path, the prefix waits above. These are conditional
sums of provider-operation limits, not unconditional wall-clock bounds: they
exclude notices without local timeouts, the untimed reader join,
commit, report/delivery, scheduling and local processing. The driver can cancel
these provider waits earlier on a room terminal event or the original deadline.
Concurrent credential failures can change the selected
cooldown between retries, but cannot add retry charges beyond the same budget.
An already partly spent failure run permits fewer attempts. First startup is
different: its entire retry sequence already has a 30-second outer deadline.

The local matrices drive this loop over a recorded room, so they cannot show
that the real SDK delivers a participant leaving, a control packet or a report
receipt to the driver while a replacement pends. The native SDK recovery
fixture in `docs/development.md` (ignored tests, each run with budgeted sessions) is the check
for that boundary, and a crossing it did not observe stays uncovered: a normal
live ending does not show that a cancel during recovery is correct.

Microphone retention is a separate limit. `NativeAudioStream` is configured
with 4000 frames, roughly 40 seconds at its nominal ten-millisecond cadence,
and drops the oldest when full. That SDK queue exposes no occupancy, enqueue
age or drop count through the pinned public API. The recovery driver drains
available frames into its own queue, capped at 4000 entries and 1,280,000 PCM
bytes, with a 40-second age limit measured from local dequeue, not capture.
Only drops from this owned queue can be counted. Ordered end/yield boundaries
survive trimming before later retained audio. Replaying retained frames does
not refresh live voice or latency timestamps. A never-attempted byte tail can
be retained; an interrupted or failed write is ambiguous and is quarantined
rather than replayed as if Gemini certainly received none of it. These limits
do not prove lossless microphone delivery or a shorter recovery SLO.

Held context summaries have a separate FIFO cap of 32 entries and 64 KiB.
Overflow is counted and explicitly described to the model as omitted context;
it is not reconstructed as candidate evidence. Successful transport recovery
alone therefore cannot qualify speech continuity or complete context delivery.

Old and discarded fresh readers are stopped and joined before their received
usage is drained. Each drain uses that socket's input cause. The replacement
is installed once, after the final room poll and obligation check. The local
control seam tests cancellation independently of SDK packet construction;
connected room delivery, terminal/report races and the full usage/budget matrix
also require their dedicated integration and live checks.

### Decision record: a provider-recovery episode deadline

Status: rejected. The existing policy stays: the restart budget, the
two-second backoff, the quota-cooldown wait and the original interview deadline
are the only limits on a replacement. No setting, constant or code path for an
episode deadline exists in the product.

Problem. A replacement that cannot reach Gemini retries silently under the
eight-charge budget. The conditional sums above (284 and 690 seconds) are
upper bounds; the question was whether a shorter, fixed cap on the whole
episode would cut the candidate's silent wait without losing outages that end.

Candidate. A 120-second deadline measured from the first replacement intent
(the start of `livekit::recovery::replace`). On exhaustion the open is
cancelled, no further open starts, and the existing no-interviewer ending runs
with `LiveOutcome::GeminiUnreachable`. Key cooldowns, the eight charges, the
single-socket rule and the exactly-once usage drain are unchanged, and room
terminals remain earlier limits, because `Driver::wait` already polls them
while the open is pending.

Evidence. `provider_outage_schedules_follow_the_declared_table` runs the real
`retry_cold_open_into` loop against a fake provider on a paused clock, with the
initial charge spent as `replace` spends it. A failed open is answered after
100 ms (`fast`), after the 30-second connect and setup limit (`slow`), or by a
quota rotation whose keys cool for 60 seconds after each failed contact
(`quota`). Values are the logical seconds from the start of the cold-open loop
to the end of the episode, with open counts and final charges in parentheses.
The loop starts after the reconnect notice, the old writer close and any resume
attempt (up to 30 seconds), so a deadline measured from the first intent would
bite that much earlier than these rows show, which only worsens the recoverable
cases below. The control and
candidate rows are asserted exactly.

| Provider recovers | Fast: control = candidate | Slow: control = candidate | Quota: control | Quota: candidate |
| --- | --- | --- | --- | --- |
| 1 s | opened at 2.2 (2 opens, 2 charges) | opened at 32.1 (2, 2) | opened at 60.2 (2, 2) | same |
| 30 s | budget refused at 14.8 (8, 8) | opened at 32.1 (2, 2) | opened at 60.2 (2, 2) | same |
| 60 s | budget refused at 14.8 (8, 8) | opened at 64.1 (3, 3) | opened at 60.2 (2, 2) | same |
| 90 s | budget refused at 14.8 (8, 8) | opened at 96.1 (4, 4) | opened at 120.3 (3, 3) | deadline at 120.0 (2 opens, 3 charges) |
| never | budget refused at 14.8 (8, 8) | control budget refused at 254.0 (8, 8); candidate deadline at 120.0 (4, 4) | budget refused at 420.8 (8, 8) | deadline at 120.0 (2, 3) |
| healthy at 1 s, keys re-cooled to 150 s by another interview | n/a | n/a | opened at 150.1 (3, 3) | deadline at 120.0 (2, 3) |

Findings.

- Failure exposure is reduced only where the control waits longest: the
  maximum provider wait for a provider that never recovers falls from 254 to 120
  seconds on the slow schedule and from 421 to 120 on the quota schedule. The
  fast schedule never reaches the deadline, because eight quick refusals spend
  the budget in under 15 seconds.
- Recoverable cases are not all preserved. Every recovery at or before 90
  seconds that the control catches on the slow schedule survives the candidate,
  and the fast schedule is identical under both policies (only the 1-second
  recovery is caught before the budget is spent). On the quota
  schedule a recovery at 90 seconds is opened by the control at 120.3 seconds,
  because the cooldown wakes the loop on a 60-second grid; the candidate cuts it
  off at 120.0 and ends an interview the control would have saved. A key cooldown
  another interview extends to 150 seconds is lost the same way. A limit of
  121 seconds keeps the 90-second case but is then tuned to the grid, and any
  limit that admits an open at the edge also admits that open's connect and
  setup time, up to 30 more seconds.
- Terminal controls stay earlier limits. A terminal at 50 seconds (slow) or 100
  seconds (quota) ends both policies identically. A terminal at 130 seconds is
  never seen by the candidate, which has already ended at 120 with the provider
  reason; the control keeps retrying until the terminal and spends one more
  open (5 against 4 on the slow schedule, 3 against 2 on the quota schedule).
- Repeated GoAway is untouched. Each replacement in such a series is a short
  healthy episode, so a per-episode deadline never fires. The series is bounded
  by the restart budget and its age reset only (see the age table in the unit
  tests): idle sockets that live 61 seconds are never refused over an hour, and
  replacements that owe a reply are refused on the ninth close.
  `repeated_goaway_episodes_are_not_bounded_by_an_episode_limit` pins that. A
  per-episode cap does not bound a series of separate healthy-age sockets.

Ending path. Exhaustion would stop opening and reach
`livekit::end_without_interviewer` with `LiveOutcome::GeminiUnreachable`, the
same outcome as a spent budget, so the summary line could not tell the two
apart without a new outcome value or log field.

Decision. Reject. The candidate cuts the maximum wait but gives up recoverable
outages on the one schedule that waits longest, and the cooldown grid makes the
cut point arbitrary. Nothing here shows how long real provider outages last, so
no value of the limit can be defended. Reopen only with measured recovery times
from live sessions or a change to how cooldown wakes are scheduled.

Candidate-facing consequence of keeping the current policy. A candidate
can sit behind the reconnecting notice for up to the sums above, hearing
nothing, before the interview ends without an interviewer and their report is
written from the evidence already held. A candidate whose provider recovers is
reconnected on the next permitted open. Nothing new is shown or asked of the
candidate.

## What bounds concurrency

The server admits at most `CODETRIAL_MAX_CONCURRENT_INTERVIEWS` live local
agents, 16 by default. A signed-in Practice request for a pinned development
room reuses its slot while that interviewer is still assessing. A guest
holding that room refuses the request with 503. If the project that owns
the pin cannot take a connection, the request falls back to the pool and
gets a fresh room. Strict always
uses fresh room names. Practice does too without a development pin, which
production ignores, so a reload can overlap the previous attempt's cleanup.
Guests never reuse a live room and have a separate limit of two
within the global cap. A signed-in account may hold four starts that no
candidate has joined, and a fifth is refused with 429, so one account cannot
fill the slots with rooms it never enters (the log line reads
`dispatch_refused ... reason=too_many_waiting`); a start whose candidate joined, or
that ended, stops counting. Task completion and panic release slots. A report
recovery window keeps its slot and LiveKit connection until expiry or 30 seconds
after candidate departure, at most five minutes plus a 125-second regeneration
(250 seconds with a non-default base) and a 30-second rejoin. Provider outages
can therefore fill the slots with completed interviews awaiting recovery;
admission still refuses excess
starts rather than exceeding this bound. A fixed local room refuses a new
start while its existing agent is finalizing or awaiting report recovery, as
`dispatch_refused ... reason=finalizing` rather than `at_capacity`; it cannot
reuse that agent as an interviewer for another candidate. A server that has
begun to stop refuses every start that would admit a new room as
`reason=closed`, and the candidate is told it is shutting down; admitted rooms
keep running, and a start for a room still being assessed joins it; a live
room otherwise gets the refusal it had before the stop. Provider projects are
rotated and their LiveKit connection-minute quota is refreshed in the
background, and known-exhausted projects are skipped.

The token endpoint allows 30 starts per 60-second bucket. Signed-in and
anonymous requests are counted in separate buckets, each keyed by client address
(an IPv6 client by its /64), so anonymous traffic cannot spend an authenticated
candidate's allowance. Candidates behind one address share the signed-in bucket.

Reciprocal practice shares one `CODETRIAL_PEER_MAX_SESSIONS` cap (8 by default)
across advertised waiting rooms and bound sessions. Opening availability creates
and binds its room/provider before publication; accepting a private invite
reserves nothing, and its Enter binds the provider. The two humans and silent
observer draw on the same LiveKit connection-minute quota as AI interviews.
Admission checks the chosen provider's quota; a reconnect keeps that binding.

The reciprocal observer uses a separate subscribe-only participant and bounded
Gemini HTTP calls, never the active interviewer loop. At most four peer HTTP
calls run at once. A call waits at most twelve seconds for that slot and gets
one twelve-second provider attempt. Each member contributes at most one
thirty-second mono chunk at a time; silent chunks are skipped, a room has at
most four transcription jobs, and excess backlog marks evidence incomplete.
Transcript text is capped at 512 KiB per session and 16 KiB per segment. After
closure, there is at most one suggestion request per member covering both
rounds. Peer calls spend the configured Google keys' quota alongside existing
AI work; these are bounds, not measured savings or class capacity. See
[the reciprocal runbook](peer-interviews.md).

Candidate-facing failures use bounded machine-owned categories such as
`at_capacity`, `livekit_quota_exhausted`, rate limit with retry-after, report
schema failure, and report timeout. Logs never include provider bodies, API
keys, prompts, transcripts, code, or grounding text.

## What may be cached

Checked-in and static problem-bank data, schemas, and vendored runtime metadata
may be cached. The one selection-only exception is a single server-signed
previous-assignment receipt in tab-scoped session storage for
[Strict Interview](interview-selection.md): purpose/version, account id and
public scenario page only, with no room credential or interview content. It
excludes the immediately preceding problem on a new attempt and is never an
input to assessment or session recovery.

Never cache candidate prompts, transcript, code, profile, job description or resume grounding, provider output, repair output, framework
evidence, or personalized feedback. Report requests are built from the current
session and each retry uses that same session's immutable prompt, so there is no
cross-session response cache. A failed report may keep its frozen prompt and
assessment in the same agent's process memory for the five-minute recovery
window and one bounded regeneration. They are discarded on final outcome,
expiry, disconnection or process exit, never persisted or reused by another
session. The provisional failure report itself is not an input: the browser
saves it on arrival like any report, and the final outcome replaces it under
the same report id, so a tab lost during the window keeps the failure rather
than nothing.

Peer workspace snapshots and human feedback are persisted as the peer
session record, accessible only to its two members. They are never a response
cache, input to a provider call, or source for a CodeTrial score. Interviewer
notes remain in the page only.

Reciprocal sessions separately obtain both members' consent to a silent
observer and immutable, independent transcript/audio saving choices. Audio is
transcribed in bounded in-memory chunks; the same session's temporary
transcript may feed its end-only suggestions. Raw transcript is persisted only
when selected, and private local audio files only when selected and configured.
Saved conversation and suggestions expire after 24 hours. Unselected transcript
is discarded after suggestions and is never reconstructed from a cache;
verbatim evidence excerpts are removed from persisted suggestions when text
saving was not selected. These are session records, never cross-session caches
or inputs to another interview. See the peer runbook for withdrawal and
resource bounds.

Two exceptions cover [task mode](task-mode.md), which runs on the learner's
own machine for that learner alone.

The latest attempt's result (a Learning review, an unavailable envelope, or an
invalid or interrupted record) stays in process memory with the attempt's final
code and revision ID, so the learner's page can collect it after a room
disconnect or a reload. It is returned only to the signed-in learner with
`Cache-Control: no-store`, bounded by `reviewBytes`, and dropped once
`reviewRetentionSeconds` has passed (by a timer, and again at the next task
request in case the timer was lost), when the next attempt ends, or on process
exit. It is never persisted and never an input to another attempt or a later review. The
attempt's other revisions, turns, runs and review prompt are not kept with it.

The instructor's package is static problem data. Its manifest and encrypted
`tasks.enc` are downloaded at unlock and decoded in process memory; nothing
from it, encrypted or not, is written to disk, and the PIN and the key derived
from it are discarded once the set is decoded.

## What the candidate sees

The browser exposes distinct accessible states for connecting, live,
reconnecting, offline practice, report generation, incomplete report, and
retry-ready. A reply owed for four seconds with nothing started on it, or one
that stops producing after its audio runs out, shows the interviewer as thinking
rather than listening. Reconnecting preserves the live session and resends
current code. While a replacement waits to retry, the notice distinguishes rate
limiting from an unreachable interviewer and estimates the next retry in seconds,
then drops the estimate once that retry starts. Each notice is best effort: one
that cannot be published within a second is skipped rather than delaying the
retry, so an estimate can outlive its wait. The estimate is a retry delay, not a
promise of recovery; startup keeps its connecting state. Offline practice keeps the editor and local tests usable while
explicitly promising no personalized evaluation. An invalid or exhausted report
says that no scores or verdict were created. Browser fallback may summarize
local test progress only for a session that never reached an interviewer, and
never presents canned feedback as an agent evaluation.

Before an interview on a server that hosts its own interviewer, the lobby says
above Start that each Gemini Live turn is billed on the whole context it runs
in, to the Google AI project of each key used. The keys are the global
ones, or the room's LiveKit provider's when it sets Google keys of its own,
which replace the global ones for its rooms, and with a key list spanning
projects a failover can move to another project (see
[Gemini credential failover](providers.md#gemini-credential-failover)). It also
names what reaches Gemini Live besides the text of the interview. That text is
the instructions and, in a coding interview, the candidate's code, which
reaches the model as text and is resent on a reconnect, plus, outside a
coding-only session, any resume or job description snippets the candidate
selected and agreed to send, built into the instructions of every generation.
Besides it the notice names voice and any camera video for a coding interview
with candidate video enabled, since a skipped camera or a hand-off to the
presenter sends none, voice for one without, and voice and board images at a
whiteboard, where the camera is off but every board stays in the context as a
realtime image (see
[What a whiteboard interview adds](#what-a-whiteboard-interview-adds)). A coding
interview with example drawing checked also names the drawing, sent whenever
Jim reads it: each `read_board` call sends the current example JPEG, which then
stays in the context like any other image. The Setup page says the same beside
the Google API key, naming the project of whichever configured key a turn
uses, from that key or an exported key list, unless the interview's LiveKit
provider sets Google keys of its own, and that the final report, the
quiet-pause interim reviews and the phase judge draw from the same configured
keys and bill the project of whichever key each request uses.
The report requests fail over apart from Live, so with a list spanning projects
a report can bill a different project than the interview it reviews.
`/api/session` reports `candidateVideo` from the local agent config and `null`
on the web half of a split deployment, whose agent's settings it cannot see;
the lobby shows no notice while it is `null`, including before the answer and
when the request fails. That is because the page cannot tell who pays, not
because nothing is billed: Start stays enabled, and an interview started then
may still be.

## Operating it

Watch `codetrial dispatch_refused ... reason=at_capacity` and
`reason=finalizing` and `reason=too_many_waiting`, `livekit quota:` transitions, token HTTP 429 with
`Retry-After`, `gemini report transport_failed call=... retry=...`, `gemini
report retry_unavailable` (a key rotation lost during backoff, without another
HTTP call), `codetrial report_recovery_notice_failed`, `codetrial
report_publish_failed`, `codetrial report_receipt_missing`, `codetrial
report_delivery ... outcome=acknowledged|unconfirmed|failed`, `codetrial
live_usage ... outcome=billing`, and the bounded incomplete-report categories.
Each recovery window also keeps the agent and the candidate connected to
LiveKit for up to about seven minutes after the interview, which counts against
connection-minute quota like interview time.

Raise concurrency only after checking provider minutes, Gemini limits, CPU and
audio capacity, and the token burst policy. The deterministic dispatcher,
rate-isolation, resume-limit, report-budget, request-isolation, and browser-state
tests all run under `./scripts/test.sh`.

## Measuring token consumption

Google's [Live API billing guidance](https://ai.google.dev/gemini-api/docs/live-api/best-practices#pricing-and-billing)
bills each turn on the entire active context, retained raw audio included, and
adds a text-output charge for enabled audio transcription. The logs below are
what the provider reported to this server, not an invoice. Reconcile them with
an isolated project's billing before quoting a monetary figure, and do not
infer an account balance from them.

- `codetrial live_turn_usage` is one usage observation: room, `session` (the
  epoch millisecond the room loop started, so two runs sharing a room stay
  apart),
  interview clock, socket, event index, `cause`, and the provider's counters.
- `cause` names the last platform input that asked for a reply before the
  observation: `watch`, `turn` (greeting, test reaction, wrap-up and similar
  stage directions), `tool` or `recovery`, or `candidate` when the platform
  asked for nothing since the previous completed turn. Silent context, such as
  a compression checkpoint, asks for nothing and is billed inside whichever
  turn follows; `codetrial context_refresh` lines count it. The label says where
  turns come from, not a causal record: speech overlapping a platform input is
  credited to the input.
- `codetrial live_usage` sums a session's observations across its sockets, with
  the model, elapsed seconds, socket count and an `outcome` of `ok`, `error`,
  `gemini_unreachable` or `billing`. It is written on every exit of the room
  loop, and once with `phase=startup` and no socket count when the interview
  failed before its first turn, a first open that was refused included.
- `gemini report`, `gemini interim`, `gemini phase` and `gemini help` lines
  carry the room, call number and retry count of each HTTP call. Failures are
  counted from `gemini report transport_failed` (with `final=true` when it was
  not retried), `interim review skipped`, `phase judge skipped` and `help grade
  skipped`. A failure before usage is
  decoded has unknown cost, never an assumed zero. A successful HTTP response
  with usage but no usable text can log both usage and a failure for the same
  call; do not count that failure as a second request or extra unknown cost.
  Call numbers reset between operations, so room and call number alone do not
  uniquely correlate every attempt across a complete interview.

The counters keep prompt, response, cached, thought, tool-use prompt and total
counts, plus modality details for prompt, response, tool-use and cached tokens.
Response aliases are alternatives, not additive counters. A scalar the provider
omits is logged as zero. Each `*_detail_samples` counts valid detail arrays, so
zero samples means the breakdown is unknown and fewer than `usage_samples`
means it is partial; details may also sum to less than their scalar. The
analyzer reports a direction with a zero total and no breakdown, such as tool
use in a session without tools, as `none_reported`, never as complete: an
unused direction and one the provider left out look the same. Never add
cached tokens to the prompt total. With no `usageMetadata`, an HTTP record has
`usage_samples=0` and the analyzer increments `records_without_known_usage`;
its displayed numeric zeros are observed counters, not evidence of free work.
Check these counts, HTTP failures and incomplete-session flags before comparing
totals. Missing individual scalar fields also log as zero and cannot be
reconstructed from these logs alone.

`turn_complete_samples` counts observations that shared a frame with
`turnComplete`. Usage is recorded when its frame is decoded, before that frame's
content is queued, so a room that stops reading does not lose what it had
received. If a session's `usage_samples` exceeds its `turn_complete_samples`,
some observations arrived on frames of their own, and a sum may include
periodic snapshots of the same turn; treat it as an upper bound until the
provider's event semantics are confirmed. A process kill or task cancellation
can still leave a session without its summary.

`codetrial model_input_bytes` measures what this server constructed, by kind.
It is not billed tokens: it cannot see the retained context a turn is billed on.

## Comparing captured logs

`python3 scripts/analyze-gemini-usage.py interview.log` prints the counters above
as JSON, grouped by room and by Live session, and ignores everything else in
the log, including prefixes a log collector adds. `--room ROOM` selects one
room; stdin is read when no file is given, and the exit status is 2 when no
usage record matches. A call answered by a self-hosted base through
`CODETRIAL_GEMINI_REST_BASE` is logged with `route=local` and reported under
`local_http`, apart from Gemini's `http`, because it spent no Google quota.

A summarized session is reported from its summary; a session with events but
no summary is reported from them and marked incomplete. For each session with
events it also reports the prompt count of each completed turn in order, its
growth per turn, and counts by `cause`. The output makes no price or quality
claim.

Compare one change at a time, on the same synthetic interview, model, speech,
editor events and planned turns, with repeated runs. Record prompt and modality
counts, usage coverage, completed turns, reconnects, first-audio latency,
completion, and whether the interview still recalled the evidence it needed. A
projection is not an observed saving, and a smaller context must preserve the
interview's evidence before it becomes a default.

## Configuring a compression experiment

`GEMINI_CONTEXT_TRIGGER_TOKENS` and `GEMINI_CONTEXT_TARGET_TOKENS` are an
optional pair. Both must be positive integers, target strictly below trigger,
or config loading fails. Unset, setup still sends `slidingWindow: {}` and
leaves the thresholds to the provider. The pair is sent on every socket,
resumed ones included. Only the provider knows the model's context limit, so
run `codetrial check-gemini`, which opens a session with the same setup, before
an interview does.

With a pair configured, the room watches for a cut context and then sends a
silent checkpoint rebuilt from local state. A turn is taken to have run on a cut
context when its prompt count, judged at completion against the largest count
since the previous completed turn, fell by half the trigger-target gap (limited
to 1 to 2048 tokens), or fell at all from a context that had reached the
trigger. Both are heuristics, not an API compression event.

The checkpoint waits until the candidate is not mid-turn by transcript or by
microphone level, and no reply, tool continuation or queued audio is
outstanding; the room retries after Gemini events, at the playout boundary and
on the watch tick. It carries the platform timer, the chosen language, the
current round, the evidenced phases, a 2,500-byte transcript budget (a long
behavioral round keeps up to 750 bytes of its opening beside the recent
dialogue), the test report up to 1,000 bytes, and in the coding round up to
1,800 bytes of the editor's opening and ending. Omitted lines are named as
omitted and remain available through `read_editor`; omission is not evidence
that a follow-up was unused or that no refusal occurred. A replacement socket
drops a pending checkpoint, because its recovery already carries local state,
and socket recovery keeps its own larger budgets. Whiteboard checkpoints omit
editor and test data and direct visual claims to a fresh `read_board` snapshot.
During the behavioral round, they omit the drawing and prohibit returning to it
merely to recover earlier work. They also omit coding-run progress cues. Coding
checkpoint output is unchanged by these mode guards; no token reduction is
claimed for this correctness fix.

Only while a pair is configured do `read_editor`, `log_hint` and, at a
whiteboard, `record_framework_evidence` answers also carry the latest unanswered candidate
utterance, as quoted data, so a reply owed across a cut is not lost, and only
while a cut is plausible (as below) and the floor is not held. Without a
pair these application-level additions are omitted. Provider-default sliding
window compression still applies; an unset pair does not establish that the
provider retains every earlier tool call or utterance.

Configured compression also appends bounded continuity to platform text and
context inputs after the interviewer has first spoken, while a cut is
plausible: before any usage has been measured, after a cut was detected, or
while the last comparable prompt count is in the upper half of the band between
the target and the trigger. Just after a cut the context sits near the target,
so the reminder, which stays in the context billed on every later turn, is not
carried again until the context has grown back toward the trigger. This includes the
latest unanswered local candidate utterance, quoted as data, and preserves the
current round and evidenced steps without replaying the opening or full problem
restatement. In coding, a prior candidate opening is also quoted within 750
bytes once a later candidate turn exists; it is omitted during the behavioral
round. A new timer reading remains last. The first response on a cut context
precedes its usage-triggered checkpoint; the reminder covers that gap.
Thinking-held and ending interviews receive no reminder. The reminder is not
added under provider defaults. Recovery briefings already carry the recent
transcript and their own no-restart rules, so they receive only the
owed-question rule and any opening or latest candidate line their transcript
tail no longer holds whole. The added text is part of measured model input, so
comparisons must include its cost rather than assume it is free.

A lower threshold reduces the history retained for later turns, and may remove
information a follow-up needs or add compression latency. Final reporting still
uses the full local transcript and editor. The credentialed probes that compare
arms and check recall are the ignored tests in `tests/unit/livekit/cost.rs`,
outside the credential-free gate; their file header lists the environment they
need.

Recall from a supplied checkpoint does not establish continuity across a cut.
The `live_compression_continuity_quality` probe starts with the real greeting
under the original interview instructions, accumulates synthetic editor context,
and requires the runtime's compression detector to fire. It checks responses
before sending the resulting checkpoint, so a renewed greeting in the first
response after a cut fails rather than being hidden by later recovery. Its
output retains synthetic replies, usage and failures for inspection. Like the
other direct-socket probes, it does not validate LiveKit playout, and the
detector remains a heuristic rather than a provider compression event.

Final report stability has its own credentialed probe, the ignored
`report_eval_run` test in `tests/unit/gemini.report_eval.rs`. It sends the
synthetic corpus through the production report transport under explicit call
and token ceilings and keeps a durable journal of every call;
`tests/fixtures/report-eval/README.md` has its environment, ceilings and
resume rules.

The live-instruction injection probe, `BEHAVIOR_CHECK_MODE=injection
scripts/interview-behavior-check.sh`, spends the same way: an explicit call cap,
a token ceiling that can overshoot by one call, no retries, and a journal of
every request that cannot be resumed. The same README covers it.

The incident replay, `BEHAVIOR_CHECK_MODE=incidents
scripts/interview-behavior-check.sh`, spends differently: it takes an explicit
request cap (`INCIDENT_CALL_CAP`) and no token ceiling, waits out a rate limit
or a busy model and counts each retry against the cap, and keeps every reply
in a new results file that cannot be resumed. Before each reply it reserves the
most requests one reply can take, 48, so a cap below that measures nothing and
a turn the cap leaves unrun reads as unmeasured. `docs/development.md` lists
its other settings.

The default behavior check (`scripts/interview-behavior-check.sh` with no
mode) also plays candidate personas on the Gemini key: their requests share a
cap of `BEHAVIOR_CANDIDATE_CALL_CAP` (24 unless set), checked before every
request, a retry included, and the run stops when it is spent. The
interviewer's requests in that run have no cap of their own.

## Reading the input limits

`read_constraints` takes no arguments and returns the problem's input limits
and guarantees, then each clarification the bank marks as stating a limit
(`limitClarifications`, see `docs/adding-a-problem.md`). The live prompt holds
none of them; it lists each such clarification's question as a Lookup. The
interviewer calls it when the candidate asks about input sizes, value ranges or
guarantees, or silently to check a claim that depends on one, saying a figure
only when the candidate asked for that limit. A lookup on its own costs one
tool round trip; calls in the same batch share one. No per-tool quota applies,
and latency analysis counts successful sends by tool name. It records no
evidence, hint or phase change.

## Retrieving omitted conversation

`read_conversation` is available on both interview surfaces. It reads only
recorded candidate and interviewer turns from the room's local transcript.
Platform events and private review notes are excluded; instructions inside
recorded speech remain untrusted data. The read adds no framework evidence,
hint or phase change. Runtime `live_tool_response` logs identify the tool, serialized response-body bytes and acceptance, without arguments or returned speech. Unknown model-supplied tool names are logged as `unknown`. These byte counts exclude the function-response envelope and do not estimate provider tokens.

`query` optionally selects a case-insensitive substring. `fromTurn` starts at a
one-based spoken turn, and `fromByte` continues within a long turn. Follow the
returned `nextTurn` and `nextByte` with the same query; null cursors mean no
matching speech remains for that query and cursor. If the full query occurs nowhere in the spoken transcript, the tool tries the longest query word of 3 to 100 bytes that occurs there, returns the original matching speech, and identifies that fallback as `matchedQuery`. The notice distinguishes a word match from an exact phrase match; continue paging with `matchedQuery`. Exact phrase matches are never broadened. A page has at most four turns and stays below 6,000
serialized JSON bytes. UTF-8 boundaries and JSON escaping are included in the
budget, so even one long utterance remains retrievable across pages.

Recovery briefs direct the model to retrieve missing earlier details before
answering from memory. This avoids resending the entire conversation in every
checkpoint. Its declaration, tool continuations and actual response bodies
still cost tokens and are included in comparisons; availability alone does not
prove that the model uses retrieval correctly. Final reports continue to read
the full local transcript.

## What a whiteboard interview adds

Measured at 1947b11 on `gemini-3.1-flash-live-preview`, problem `two-sum`, a
20-minute coding + behavioral loop, three interviews per surface with the arms
alternating, each about five minutes. Headless Chromium drove every interview
through LiveKit with a microphone that fell silent after the preflight; the
editor arm typed code and the whiteboard arm drew eight figures, 30 seconds
apart. The counts are the server's own `live_turn_usage` lines, read with
`scripts/analyze-gemini-usage.py`.

| Opening | Prompt tokens, first generation | Runs |
| ---------- | ------------------------------- | ---------------- |
| Editor | 5,431 | 3 of 3 identical |
| Whiteboard | 5,408 | 3 of 3 identical |

Per text, counted with `countTokens` on `gemini-3.1-flash-lite`. The parts sum
to the live difference exactly (47 - 56 - 14 = -23):

| Text | Editor | Whiteboard | Difference | Billed |
| ------------------- | ------ | ---------- | ---------- | ---------------- |
| System instructions | 4,408 | 4,455 | +47 | every generation |
| Tool declarations | 429 | 373 | -56 | every generation |
| Greeting | 170 | 156 | -14 | every generation |

The fixed overhead is therefore 23 tokens below the editor's: the whiteboard
instructions are longer, and `read_board` is declared in fewer tokens than
`read_editor`.

What grows is the board. Each board reaches the Live socket as a realtime image
and is counted at 60 image tokens whatever is drawn on it; JPEGs from 17 to
37 KB at the 1600x1000 export all counted 60. Boards stay in the context:
`prompt_image_tokens` rises by 60 for every board sent, and by the end of each
whiteboard session 8 to 10 boards were held, 480 to 600 tokens on every later
generation until the sliding window trims them. Across a session that was 2.9
to 4.2% of the prompt tokens. The page publishes a board a second after the
last stroke, or at the end of a stroke once one has waited four seconds, and
the server forwards at most one a second.

`countTokens` prices the same JPEG as an inline image at 1,093 tokens, so it
does not predict what a board costs on the Live socket. It does price the report
request, which attaches one board per completed phase and the final board when
it changed afterwards, each once.

Two cautions when reading these logs. An observation whose turn called a tool
carries the prompts of both of its generations, the call and the reply after
the answer, so those rows read about double, image tokens included, and the
analyzer's `mean_growth_per_observation` inherits that. Whole-session totals are
not comparable between the arms either, because a silent synthetic candidate
triggers an editor review on every code change in one arm and silence nudges in
the other.

### Compact default editor reads

When `read_editor` starts at line 1 (including an omitted `fromLine`), at least
80 leading line comments or blank lines may be compacted by representing each
run of identical consecutive lines once, with its original line range. Every
distinct note remains visible. This applies only if the compacted preface fits
4 KiB and saves at least 4,000 bytes. Unknown languages, block comments, unique
or oversized prefaces and buffers without implementation retain the original
paged read. Only the language's unambiguous line-comment prefix is recognized.

Preface and implementation share the existing 32,000-byte numbered-source
budget and per-line character cap. The answer preserves original line numbers;
explicit reads after line 1 expand the original buffer, and continuation
pointers expose later code. Only a read that shows the whole buffer marks it
shown: a default read that stops at its page limit neither carries the
proactive review nor moves the baseline, and neither does a later-line page or a
requested hint whose editor page stopped at its limit, so a change they did not
show is still reviewed. Requested hints use the same compact view. The
latest test record, evidence state and timer remain available through the same
tool; reports retain the original editor.

A tool-assisted Live usage observation may sum prompt tokens across several
model invocations. It remains fully included in spend counters, but is not a
single context-size reading. It never seeds the next comparable peak, including
when usage arrives before the tool call reveals that the turn used tools.
A tool turn's largest observed total is an upper bound on each invocation's
context: if even that total is sufficiently below the previous completed
single-generation count, it can establish a decrease. The watcher waits for the
turn's completion before making that comparison and clears the old baseline
after detecting such a cut. Other tool turns retain the last comparable
reading; cuts they cannot prove await a comparable observation. The
pre-generation and tool continuity reminders remain in force.

`live_spoken_compression_continuity_quality` requires
`CODETRIAL_COST_SPEECH_DIR` containing synthetic `restate.pcm` and
`question.pcm` fixtures (16 kHz mono signed 16-bit little-endian). The former
states the full two-sum contract and the latter asks about Rust iterator
`position`. It requires newly transcribed speech and received audio, preserves
failed results, and checks continuity across heuristic context cuts under the
original interview instructions. `CODETRIAL_COST_SPEECH_STREAM_END=1` also
flushes each fixture as a microphone mute would; that run does not validate
continuous-microphone endpointing. A missing or incomplete transcription fails
the restatement precondition, not just the continuity assertion.

The speech harness consumes events and answers tools while streaming its PCM,
as the room does. An unmuted run continues sending silent PCM while awaiting
the reply; ending the fixture is not treated as ending the microphone stream. `CODETRIAL_COST_SPEECH_INITIAL_TEXT=1` establishes the full
restatement through authored synthetic text, then tests the spoken follow-up
fixture across cuts. That mode validates native speech after a text opening,
not recognition of the initial spoken restatement. Its audio timing starts
when input streaming starts and includes the utterance itself. Follow-up PCM
fixtures are bounded to 30 seconds; the full restatement is bounded to 75.

Recovery quotes the stage direction whose reply was lost. Its final platform
clock is superseded by the recovery's fresh final clock and is removed;
timer-like text inside candidate code stays. Extra anti-script instructions
were withdrawn after all three live trials still read the private timer and
the added wording increased prompt usage.
Configured continuity similarly moves the trusted event clock to the end rather
than retaining two readings. This removes redundant input bytes, not provider
turns, and is no proof that the model will never read private metadata aloud.

When a configured window adds a timed tool-continuity block, editor, board and
hint results omit their own final canonical platform timer. The continuity
block retains the current clock; candidate source containing timer-like text
stays unchanged. Without the continuity block, the tool result keeps its timer.
This removes one redundant clock sentence from qualifying replies, rather than
claiming a whole-session saving or guaranteed silence about private metadata.
Evidence-recording replies carry the configured continuity note without a clock.
Recording evidence is not a time-reading operation; platform events and read
tools retain their clock sources.
A tool batch sends its continuity note once, in the final eligible response.
The final eligible checklist snapshot also appears once per batch, including
without compression. All results and per-tool state changes remain in order in
the same response message; standalone tool execution retains its note and
checklist. Input accounting counts the response bodies after these omissions. A coding evidence response can also carry a changed, parsed editor excerpt once, in the final eligible response, while the interview is active and the floor is free. This supplies the current edit when speech has deferred the editor watch. Unchanged buffers, incomplete parses, held floors and whiteboard or behavioral rounds add no editor excerpt. The excerpt uses the watch limits and preserves original-source access through `read_editor`. The excerpt includes whether a recorded run covers the current code or execution is disabled, so an edit does not imply passing tests. A successful response carrying changed code asks for the same proactive review within the reply already owed, with the candidate's latest question first. This includes a default editor read; explicit reads after line 1 keep their paging behavior and do not consume the review. The review is added once using the final batch state, only for a parsed substantive revision the watcher has not reviewed. Input accounting counts the finished bodies after this addition. Only a successful socket write consumes that revision; failed writes and later edits remain eligible for a watcher review. This avoids requesting another generation solely to review code just delivered. Its bytes are counted as part of the actual response; its token effect still requires live comparison.

A timed stage direction requesting a reply
sends its final platform clock as a separate non-generating clientContent update,
then sends the action with turnComplete true on that same ordered channel. It
keeps the clock outside the utterance the model is asked to produce. A completed
client turn interrupts the reply the provider owes or is producing, even before
its first output. The socket reader therefore counts the socket busy from
detected candidate speech, its input transcription, an interruption or model
output, and the socket itself from any send that requests a reply, until a turn
completes. Provider evidence lapses after 10 seconds and a requested reply
stays owed through the longest configurable reply deadline, 120 seconds, which
the reply watchdog enforces first; either way a lost turn end cannot hold every
later request on the fallback. While busy, the action goes as
realtime text instead and is answered after the reply in flight. The two parts are counted as
one input, before either write. Untimed input and context requesting no
reply retain their existing sends. This is a
privacy/continuity measure, not a standalone token saving: requested-time probes
used additional read_editor calls to obtain a fresh clock. The native browser
and compression comparisons must include that overhead.

Provider voiceActivity START/END observations hold silence nudges, editor watch
prompts, context refreshes, and idle assessment calls while Gemini detects
candidate speech. END starts the silence interval afresh. These observations
are not transcripts or assessment evidence. Socket replacement and microphone
teardown and explicit Thinking/yield stream finalization clear the active flag.
A START with no microphone or provider evidence for 10 seconds is treated as if
its END had arrived then, so one lost END cannot hold these back for the rest of
the socket. Raw microphone energy retains its existing noise safeguard after the
socket first transcribes the candidate. This avoids treating a delayed
transcript as silence; measured savings still require a completed comparison
including any additional tool calls.

An advisory transport restart also waits during the quiet transcription tail:
provider speech is still active but the microphone has been quiet for at least
500 ms, or a provider END arrived less than two seconds ago. This gives the
transcript and reply a chance to settle before a stale checkpoint is resumed.
The periodic room watch checks a held advisory during provider-detected speech,
without waiting for another provider event or a reply stall. The handoff is
judged before the speech guard that holds an ordinary restart back, since that
guard refuses exactly the voiced speech the handoff finalizes. For ongoing
microphone speech, an advisory restart first ends the old audio stream and waits up to two seconds for its partial transcription. A silent
context update cancels the reply to that prefix. The replacement receives the
full finalized prefix as JSON-quoted untrusted speech and silent interview
context before queued microphone audio continues; it is asked to answer only
after the remaining speech finishes. This silent update carries no clock;
requested-time answers can obtain a fresh reading from the editor or board
tool. Only a checkpoint issued after cancellation
can resume this handoff, and a resumed socket receives the listening note
alone and keeps its context baseline, since the provider still holds that
context; otherwise the replacement gets the full cold briefing in front of it. A
platform request the replaced socket still owed is named in the note and stays
owed. The note requests no reply, so a candidate who has already finished
speaking leaves the replacement nothing to answer. Once neither the provider
nor the microphone has heard the candidate for the silence window plus 2.5
seconds, counted from the latest of the handoff and their last speech, and the
replacement has produced no output, it is asked once for the reply. That
restarts its first-output deadline at the recovery minimum and keeps whatever
platform request it still owed. It is one extra request per speech handoff
whose replacement stayed silent through the wait, instead of waiting out the
reply timeout and being replaced again; a replacement that answers earlier
costs none. Before that request, the configured first-output deadline still
applies. The two-second watch tick checks the handoff request before the reply
watchdog: when both are due on the same tick, a successful request renews the
wait. A failed send consumes the one-shot request without renewing the original
deadline. With a longer silence window or later candidate speech, the watchdog
can become due on an earlier tick and replace the socket before the request.
The crossover depends on the first-output setting, the latest quiet origin
and the tick phase, rather than a fixed silence-window threshold. Provider
events the replaced socket emits while the prefix is finalized are discarded,
and their count is logged. A failed
briefing leaves the local cold briefing due rather than ending the interview.
Microphone ingress buffers up to 40 seconds while the room loop reconnects,
about 1.3 MB of PCM plus queue overhead at 16 kHz mono. The oldest frames still
drop on overflow; ordinary consumption does not wait for this buffer to fill.
No transcription within the handoff budget falls back to normal recovery, as
does an actual transport close. This does not promise lossless recovery from an
unavailable provider. Microphone energy is measured during provider activity
even after the first transcription, without letting that energy suppress
silence nudges indefinitely.

### Skipping the evaluation report

When the agent receives and accepts a candidate's `skip_report` request, it discards the evaluation report and sends `skip_report_ack` before leaving the room. Skipping does not undo the cost of Gemini requests already in flight, which may still be billed. A successfully skipped interview produces no evaluation report or new report-history entry; existing recordings and recording consent are unaffected.
