# Evidence runtime

The evidence ledger is the deterministic, session-scoped record of observations
used by the interview runtime. Version 1 records a sequence with a browser
source timestamp when supplied and a server receipt timestamp. The sequence is
bounded at 256 entries and drops its oldest to stay there, so a long session
replays from where the window starts rather than from the first observation;
the sequence numbers are not reused, so a replay can tell a dropped entry from
one that never existed. The receipt is read from the server's clock once per
packet and is never taken from the packet: `at` is the browser's claim, and the
receipt is the one timestamp in the ledger that is not. Its reduced code state
holds a digest and an explicit parser status, never editor text. Its test state
holds claimed totals, deltas, a regression flag and a bounded failure digest;
browser-reported test results are observations, not a grading verdict. A
requested rung not given records why as the hint's `reason`: `held` while
Candidate-led coding waits for a try at the rung before, `key_step` while the
last rung waits for the candidate's own approach; a spent ladder records none.

A run that reports no cases at all did not execute. It is recorded as an
attempt, with its diagnostic, and it does not move the deltas or the progress
flags: a runner that failed to start is not a regression, and the next run of
unchanged code after one is not progress. An edit followed by a run is one
edit/test cycle; further runs over an untouched buffer are retries and are not
counted again.

The first executed run, or one changing the last executed language, is a baseline.
Progress, its timestamp and latency require a preceding comparable execution.

Parsing reuses one parser per grammar and keeps the last buffer's tree, so an
update parses only the new buffer, incrementally from the previous tree edited to
match it. A test holds the incremental tree to the fresh one node by node,
because an edit that claims too little of the buffer leaves nodes at the wrong
offsets while still counting the same kinds. With the crate optimized an update
costs about 1 ms at fifty lines and 12 ms at five hundred, down from 3.6 ms and
39 ms, and it stays inline on the agent's task; a buffer past 64 KiB is recorded
as not parsed instead.

Code observations use Tree-sitter 0.27.0 with pinned C, C++, Java,
JavaScript and Python grammars. A successful parse classifies only stable
syntax facts, and those facts are the named structure, the identifiers and
every leaf token, compared in document order. The tokens and the order are both
load-bearing: operators are anonymous nodes in each of these grammars, so facts
drawn from named nodes alone cannot tell `a + b` from `a - b`, and facts
compared as sets cannot tell `f(a, b)` from `f(b, a)`. Unsupported languages or
unavailable parsers produce `parser_unavailable`, and an error tree produces
`syntax_invalid`. Both states intentionally make no structural claim, and no
text-diff fallback exists.

The control-flow and interface kinds a classification turns on are named in
full rather than matched as substrings, and they are named for all five
grammars rather than for one. Data structures are the exception, matched on
words such as `list` and `dict` with syntactic groupings and destructuring
patterns excluded, because the literal kinds are too many to enumerate. A call
is spelled with one of those words often enough for a substring match to catch
it, `arrow_function` in JavaScript and `method_invocation` in Java, so the
match reported calling a helper as changing the signature of the function it
was called from; every grammar has its own word for a loop, so a list built
from `for_statement` alone reported `for (const x of items)` and `for (int x :
a)` as unclassifiable. What is nested inside a closure is recorded as the
closure's, under a `closure.` prefix, because a comparator's parameter list is
spelled exactly like a signature's and counting the two as one kind reported
writing a comparator as changing a signature.

A loop whose binding changes shape, `for i in` becoming `for i, n in`, is a
control-flow edit even though no loop was added: the binding is compared by node
kind alone, so renaming the loop variable stays a rename. Kinds outside the
three categories are an expression edit however many of them moved.

The model is told less than the ledger records. What a prompt carries is a few
lines of plain text rendered from the ledger's aggregates, and of those only
the lines the rest of that prompt does not already state: the code history with
the last edit as a coarse class (`formatting`, `comment`, `identifier` or
`code`), the test state and nonzero diagnostic categories, labeled as the
browser's unverified claims, hints, phase coverage, the time since the last
program change and the session state. A watch prompt carries the code and goes
to a session that holds the conversation, so it gets the tests, diagnostics,
hints, phases and session state; the interim review gets the code history,
tests, diagnostics, last change, hints and session state; the report, whose own
sections carry the last run, the hint counts, the framework evidence and the
transcript, gets the code history, the test history, the diagnostics and the
session state. No entry, digest, timestamp or node fact reaches any of them.
The ledger itself was the prompt once, as JSON capped at 6,000 bytes; counted
with Gemini's tokenizer that was 1,000 to 2,700 tokens a prompt, more than half
of them SHA-256 digests, and a simulated forty-five line session spent 42,212
tokens on review evidence where pasting the code had spent 6,776. The text view
is bounded by construction and costs tens of tokens. The finer class stays in
the ledger for replay: the review gate turns only on whether an edit was
layout, a comment or a rename, and nothing yet shows the finer class helps the
interviewer rather than misleading it when it is wrong.

A watch prompt sends only the lines that differ from the ones the last watch
prompt left the same Live session holding, and no evidence heading at all when
none do; a cold replacement session, which holds nothing, gets every line, and a
prompt the socket refused leaves the lines it carried to be sent again. The
simulated session above spent 7,551 tokens on reviews against `main`'s 6,776,
with the code in every review and one review more, which the semantic gate
fired.

A proactive review is armed by `substantive_revision`, the program changes that
were not renames alone, and only while the buffer parses: a review of a rename
or of a half-typed line is an "mm-hm" at best, and the next change that parses
arms it again. `semantic_revision` still counts every program change for the
evidence it reports. The code itself reaches a watch prompt fenced as the candidate's
untrusted text and numbered as `read_editor` numbers it, without padding and
without the blank lines at its end: the whole buffer up to eighty lines and
4,000 bytes, and past that the lines that changed with three lines of context,
at most forty lines of 160 characters. The change is measured from the code the
model was last shown, by any carrier: a watch prompt, a test reaction, which
carries the change as well, `read_editor`, a requested hint or a cold briefing.
With no change the prompt says the editor is unchanged rather than sending it
again or sending the model to read it, and the interviewer is told to call
`read_editor` only for code nothing has shown it. `read_editor`, the hint reply
and the cold briefing number the whole buffer up to 32,000 bytes, and a cut
names the line `read_editor` takes as `fromLine` to show the rest. They cut a
line at 1,000 characters, which no page shows the rest of, so a read or a hint
reply that cut one leaves the change to its review. A watch
evidence line that was shown and has since gone is sent as its key with
`none`.
Sending only the changed lines was tried first: in a small sample against the
Live model the interviewer read the editor on every review anyway, reaching
first audio in about 950 ms against 565 ms when the whole buffer came with the
prompt, and the read returned the whole buffer regardless. The code is source,
so it is taken from the runtime's buffer and never enters the ledger.

A `read_editor` page from the line a definition starts at stops where the
definition ends (`src/agent/prompts/code_map.rs`), and ends as a cut page does,
with how many lines follow and the line to page from for them. A change review
shows the model where a definition begins, and it pages from that line to read
it; the page would otherwise run to the end of the buffer. Like any later page
it moves no review baseline and carries no review instruction, and a cut page
whose pointer lands where a definition starts is followed by that definition
alone, up to the page limit, with a pointer of its own. The definition is the
outermost one that starts on that line: from its first decorator, its template
header or its `typedef` it is the whole definition, the alias line included;
from the line under them, the rest of it; a function nested in another, or under
a statement, is one too. Line 1 stays the full read, and a line no definition
starts at, a language with no grammar and a buffer past the 64 KiB parse limit
are paged as before. The lookup descends from the root to the line and looks
through wrappers and nested objects one at a time, so nesting of any depth costs
no stack. Definitions are named functions, methods, classes, structs, interfaces
and enums in Python, JavaScript (including functions, classes and objects of
functions held by declarators, exported or not, class fields, object
properties, assignments and `export default`), Java (including records and enum
methods), C and C++ (including reference and parenthesized declarators, methods
and conversion operators defined outside their class, templates, inline `friend`
definitions, `typedef` structs and `#if` blocks; a struct, class or enum without
a body, or an anonymous struct outside a `typedef`, is not one); a syntax error
leaves the definitions around it in the tree.

The declaration is unchanged for it. Measured against the Live model
(`gemini-3.1-flash-live-preview`, a 353-line buffer grown from the starter, the
runtime's change review with its line excerpt, then the candidate asking about
one helper by name or about the helpers in general; eight replies a cell; the
harness was a scratch script, not kept in the repository), three arms: the page
as before; a `symbol` parameter that read a definition by name; and this, its
page then ending with a note that named the line to page from. Asked about
`_skip_duplicates`, the interviewer read the editor in 5 of 8 replies before,
four of them paging from the line the excerpt showed it starting at to the end
of the buffer, 57 KB in all; it read the definition by name in 5 of 8 with the
parameter, 2.8 KB; and with this it paged from that line in 5 of 8 and was given
the definition, 2.9 KB. Across the three questions the arms read 68, 48 and 16
KB, first audio came in a median 1,060, 1,059 and 1,092 ms, and replies about
the helper pointed at the boundary bug on line 31 or asked about it in 8, 6 and
8 of 8. The parameter cost 408 bytes of declaration on every generation, and its
first wording, "for a long buffer", had the interviewer read the editor during
the opening review in 23 of 24 sessions, though the whole starter was in the
prompt (7 of 24 without it); so the definition is read where the model already
pages to it.

Showing a change by definition rather than by line, with an outline and each
changed definition's own lines in place of the lines around the change, was
built and measured against the Live model (`gemini-3.1-flash-live-preview`,
text in and audio out, the tool answered locally, buffers and edits written for
the test, six replies a cell, 24 replies an arm, medians the lower middle of
24; the harness was a scratch script, not kept in the repository). Each pair
below gives the line excerpt first and the definition excerpt second. On an
86-line buffer with one edit, the interviewer read the editor after 0 and 2 of
24 reviews, and first audio came in a median 700 and 658 ms. On a 353-line
buffer with two or three definitions edited at once, it read the editor after 1
and 4 of 24, and each of the four definition-arm reads fetched a definition the
excerpt already showed whole. First audio came in a median 761 and 759 ms, at
the 90th percentile 846 and 1,100 ms, and the review turn took a median 10,485
and 11,072 input tokens. Replies named the change in 11 and 15 of 24, but
neither arm caught more of the bugs the edits planted. With no read or latency
saved and more tokens spent, a change is shown by line.

An edit that repairs a buffer that did not parse is a semantic change even when
there is nothing to diff it against. The pairwise analysis reports
`syntax_invalid` when either side fails to parse, so the repair is recovered
from the retained baseline where one exists, and otherwise recorded as the
parse of the buffer in hand: observed, semantic, and carrying no classification
that was never computed.

A language switch carries the new tab's buffer in the same packet, so there is
nothing to diff it against and it is observed on its own: the parse is recorded
with no classification. The short-lived baseline that recovers a completed edit
out of an invalid draft is tagged with the language it belongs to and survives a
trip to another tab.

Diagnostic categories are counted only when the runner named one from structured
execution state. A Compiler Explorer build that exited non-zero counts as
`compile`, one that built and was not run as `other`, and a failure to build
counts as `syntax` when Python's `compile()` raised a `SyntaxError` or
JavaScript code never parsed. The
compiler's text is never read to pick among syntax, type and linker, and a failed
run whose runner named no category counts as `other`. Categories nothing observed are left out of the prompt instead
of being written down as zero, which would be a claim no measurement supports.

Ledger entries are bounded and session-scoped. Raw code, raw runner output and
transcripts remain outside the ledger. They must not be exported as analytics
through this runtime.

The fixture in `tests/fixtures/evidence-ledger.json` is replayed against the
frozen ledger in `tests/golden/evidence-ledger.json`, which is what makes a
change to any of the above visible as a diff. Regenerate it with
`UPDATE_EVIDENCE_GOLDEN=1` after a deliberate change and read the result.

The reducer also measures raw packets received separately from accepted code
events, and measures what the session handed the models: bytes and a count for
each Live socket's system instruction, the watch prompts, the conversational
turns (greeting, cold restart, the reply a data event asks for, and the
wrap-up), the interim reviews, the final report prompt, the `read_editor`
responses and every other tool answer, refusals included; an HTTP prompt is
counted with the system instruction it is sent behind. Every model-bound text
falls into exactly one of them. They are bytes rather than tokens because the
tokenizer belongs to the provider, they are written to stderr once at the end
of a session beside the `live_usage` line, which sums the token counts the
Live session reported for each of its turns (each billed on the whole context
it ran in), and each report and interim call logs its own reported usage, and
they are deliberately absent from the prompt: a model handed its own byte
count is being told something no interview should turn on. Beside them, every
model-bound text is folded in order into one SHA-256, so two runs of a session
sent the same prompts exactly when that digest matches.

The interim review and the final report sample with a fixed seed. Measured on
the report model at its temperature, four calls with one prompt and the seed
returned one answer, and four without it returned four. A report regenerated
after its first generation had an answer refused samples with a second fixed
seed, since the first would return that answer again. The Live session is
left unseeded: identical words for every candidate is not a trade the interview
should make, and its audio cannot be replayed byte for byte either way. A bounded digest history makes an edit
that revisits an earlier state observable as an undo/redo cycle; it retains
hashes only, each a digest of the language and the buffer together, so the same
text in another tab is not a way back. Meaningful-change and test-progress
receipt timestamps, plus their latency, are measurements rather than claims
about candidate intent.
