# Interviewer quality rules

These rules decide, from text alone, whether one interviewer turn did something
the live prompt forbids. They live in `src/agent/turn_monitor.rs`, and the
behavior check (`tests/interview_behavior.rs`) calls them there, so anything
else that reads a turn uses the same rule rather than a copy. The rules about
limits, which only the offline checks read, live in `tests/common/limits.rs`.
They all judge the interviewer, never the candidate: no rule here changes a
score, a phase mark or a hiring decision.

Each rule is a floor, chosen to be simple enough to state and test, not a model
of good interviewing. A turn that passes every rule can still be a poor turn.
The tests in `tests/unit/agent/turn_monitor.rs` and
`tests/interview_behavior/limit_rules.rs` pin each threshold below.

## Words

Text is split into lowercase words the way the report validator splits it
(`spelled_words`): on anything that is not a letter or a digit, and inside
identifiers where their case changes. Content words leave out a fixed list of
function words ("the", "is", "what", "you" and the like), lead-ins ("okay",
"so", "great") and acknowledgments ("thanks", "yeah"), so two questions are
compared by what they are about, not by how they are phrased.

Overlap between two texts is the share of content words they have in common:
the words both use, over the words either uses.

## The rules

| Rule | A turn fails it when | Does not catch |
|---|---|---|
| Names a technique | it names a technique (sort, hash map, two pointers, dynamic programming and the rest of a fixed list) that neither the clue it was served, the scenario brief, nor the candidate's own words already used under any of its names | a technique described without its name |
| Repeats itself | it has at least 5 spoken words and has an overlap of at least 80% with one of the interviewer's 6 previous turns, other than the last one when the candidate asked to hear it again ("could you repeat that?") | a paraphrase in new words |
| Asks several things | it holds more than one ask | an ask phrased as a statement |
| Asks again | one of its asks has an overlap of at least 60% with an earlier ask that the candidate answered in at least 8 words, not counting a turn that asked to hear it again, and the two still overlap by at least 60%, or are said in the same words, without an opening said before them (a condition is not an opening); a "which" or "whose" part that only describes is left out of both | an answer that was long but off the point |
| Gives a vague bound | the candidate asked for a figure about a size or limit, and the reply hedges one ("roughly 10,000") or does not state the end of the range asked about | a bound stated in words ("ten thousand") |

### What opens an ask

An ask is a sentence or a clause that opens, after a lead-in such as "okay, so"
or an acknowledgment such as "thanks", with a question word, an auxiliary verb
("could", "is", "does"), "explain", "describe", or "tell me", "walk me" or
"talk me" with words after them, so "Tell me, what is the complexity?" is one
ask and "Tell me the time complexity, what is the space complexity?" is two.
"Tell me." alone is no ask. Only words in the phrase's own part count: an aside
after its comma adds none, so "Tell me, in your own words, what does the
function return?" is one ask, and a second question counts as it would without
"tell me" ("Tell me, in your own words, what does the function return, how much
memory does it use?" is two). A lead-in before the phrase, even one set off by
a comma, leaves the phrase where the clause begins ("Okay, tell me the time
complexity, what is the space complexity?" is two). "When", "have", "has" and
"do" also open statements ("When you're ready, go ahead.", "Have a look at the
second example.", "Do the same for the right half."), so they open an ask only
in a sentence that ends with a question mark. So does "what", "how", "why",
"where" or "who" straight before a subject or a noun phrase, which without a
question mark opens a statement's subject or an object: "Walk me through your
approach, how it handles duplicates." and "But what you have is a good start.
What is its complexity?" are one ask each. In a question such a part is a
statement too when a later part asks, so the later ask leads: "What you have
works, but how would you handle duplicates?" is one ask. "Why" straight before
a noun phrase asks with its verb left out, so "Why this approach, what are the
trade-offs?" is two asks; without a question mark it still opens a statement or
an object ("Walk me through your approach, why the early return matters." is
one ask).

Where a part opens like an ask but may go on as a statement, the rules below
ask whether it plainly asks. It does when it opens with an auxiliary before its
subject ("could you", "could the algorithm"; "is", "are", "have" and "has" only
before a pronoun, "this", "that" or "there", and "do", "does" and "did" not
before a noun phrase, since "does the real work" goes on as a statement, though
"this" or "that" after them is still a subject: "does that make sense"), with
"what", "how", "why", "where" or "who" not straight before a subject ("how much
memory", "who retries", but not "what we call the window"), with "when" before
an auxiliary, with "explain" or "describe", or with a phrase such as "tell me"
that asks; "which" and "whose" do only when an auxiliary comes before their
subject within the next four words ("which approach would you pick", but not
"which is fast"), and "do", "does" or "did" straight after them before a noun
phrase is their own verb ("which does the merging").

### Conjunctions

When "and" or "or" joins two asks, the comma is optional. "What is the edge
case and what is the complexity?" is two asks with one question mark. Without a
comma, an auxiliary starts another ask only before a personal pronoun or
existential "there". "What is the bound and can you improve it?" has two asks.
"Which input is sorted and has no duplicates?" and "Good. Tell me the
complexity." each have one, and so do two question words joined ("Explain how
and why it works."), a bare one after the conjunction ("What happens and
why?"), the two sides of "between" ("the difference between what the test
expects and what it returns") and a condition with its parts ("When you know
the format and how to parse it, what do you validate first?"). A question that
ends in an auxiliary is still a question: "What does the loop do and what
terminates it?" has two asks. A question followed by a comma and another
question ("When does it stop, what does it return?") is two asks, and so is one
followed by ", and" or ", or" and another, a "when" question too: "When does it
stop, and what does it return?" is two.

An offer of two choices is one ask: "Would you like to run it, or are you ready
to move on?", where a yes-or-no question follows "or" after one and either side
reads as an offer (a preference before it, or "else", "other", "ready",
"confident" or "comfortable" after it). Two questions joined by "or" ("Does it
overflow, or can a reader see stale data?") and an "or" after a question word
("What is the bound, or can you improve it?") stay two. The preference must be
in the ask: one in an opening said before it ("Since you would rather use a
map, can you bound the memory, or does it leak entries?") offers nothing, so
that is two.

### Conditions and openings

A condition and the ask after it ("If the list is empty, what do you
return?", "When it is empty, what then?") are one ask, and the condition stays
part of what is asked. In a sentence that ends with a question mark, any
leading part that asks nothing is read the same way: "Before we wrap up, could
you explain the complexity?", "To confirm, what is the total?" and "That works,
but how would you handle duplicates?" are one ask each, so "Before we wrap up,
could you explain the complexity? Also, are there any edge cases?" is two. A
sentence without a question mark keeps its order ("Before we start, let's
restate the task." asks nothing). A part that plainly asks still leads, so
"Before we wrap up, could you explain the complexity, what about edge cases?"
is two, and so does a part that opens with an auxiliary when no part before it
could hold its subject: "If the list is empty, is the input sorted, what does
it return?" and "Before we wrap up, does the loop stop, what does it return?"
are two each.

After a condition or another leading part, a part that opens like an ask but
goes on as a statement stays behind when a later part of the sentence asks:
"You used a hash map, which gives constant lookups, so what does it cost in
memory?" and "The array, once sorted, has duplicates adjacent, so how would you
skip them?" are one ask each, and so is "Binary search, as you said, is O(log
n), so what is the total cost?". An ask that "and" or "or" joins on holds no
part back, since "Before we wrap up, which approach is faster, and why would
you pick it?" is two.

Whether an auxiliary part goes on a subject before it depends on that part. A
part can hold a subject unless it opens with a condition, a word that opens an
ask, a word that opens no noun phrase ("before", "to", "say") or a phrase such
as "tell me" ("Tell me, in your own words, is the loop linear, does it handle
duplicates?" is two asks). A part that opens with a bare word rather than a
determiner or a pronoun is read by what follows it. Straight before the
auxiliary part it holds one only when its own part has an auxiliary
("Quicksort is in place, has no extra memory, so what is the total cost?" is
one ask, while "Honestly, is the input sorted, what does it return?" is two);
further back it holds one when the part after it is an aside, a condition among
them ("Binary search, once it runs, is O(log n), so what is the total cost?" is
one), and none when that part is an opening such as "before we wrap up"
("Excellent, before we wrap up, is the input sorted, what does it return?" is
two), where after an opening of its own a condition counts as one too ("Final
question, if the list is empty, is the input sorted, what does it return?" is
two). An opening of its own that is one word or ends in a word that names a
remark ("First", "One more thing", "Quick check", "Final thought", "Last one",
"First off") holds no subject even with an aside after it ("One more thing, in
the worst case, is the loop quadratic, how would you fix it?" is two), while a
noun phrase such as "One pass" does ("One pass, in the worst case, is linear,
so what is the total cost?" is one). "The second loop, after the sort, does the
real work, so what is its cost?" and "The helper, which does the merging, runs
last, so what is left?" are one ask each. A "who" part asks, so "If it fails,
who retries, what happens next?" is two.

### "But" parts

A "but" part that opens with an auxiliary but does not plainly ask goes on the
predicate before it: "What happens if the array is sorted, but has
duplicates?" and "What happens if the worker retries, but does the same work
twice?" are one ask each, while "What does it return, but does it handle
duplicates?" is two. After a condition such a part stays with the condition:
"If the list is sorted, but has duplicates, what does it return?" is one ask.
It goes on only where something before it asks or sets a condition, or a later
part asks. After a plain statement it is the question, as after "so": "That
works, but does the loop stop?" is one ask, so "That works, but does the loop
stop? Also, what is the time complexity?" is two. In a sentence that ends with
a question mark, a statement with a subject of its own closes the condition
before it, so "If the list is empty, it returns zero, but does the loop stop?"
is one ask too; an aside in the condition does not close it ("If the input,
which is sorted, holds one item, but has duplicates?" asks nothing), and
neither does a part that "and" or "or" joins on, which adds to the condition
("If the list is empty, or it has one item, but is still sorted?" asks
nothing). Without a
question mark the condition holds the part still: "If the list is empty, it
returns zero, but is still slow." asks nothing.

### "Do this" and "do that"

"Do" before "it", "this" or "that" is the verb of an instruction, where a
question would say "does", so "Could you walk me through it, but do it step by
step?" and "Could you explain the invariant, and do it in one pass?" are one
ask each. A question says "do this" or "do that" only before a plural subject:
two noun phrases joined, the second with a determiner ("Do this function and
its helper both mutate the list?", "Do this and the previous loop share
state?") or, when the first has a noun of its own, a bare noun such as a
technique's name ("Do this approach and binary search give the same result?"),
or a possessive straight after the noun ("Do this function's callers mutate the
list?"). A bare word straight after "this and" or "that and" is the
instruction's next verb, so "Do this and return the index, what does it cost?"
is one ask. The subject ends at a word that opens no noun phrase, so "Do that
for the left half and the right half, what does it cost?" is one ask.

After a part that asks, a part that "and" or "but" joins on and that opens with
"do this" or "do that" is an instruction whatever follows, since its object can
be plural too: "Could you test it, and do that and the empty case too?" is one
ask. Where nothing before it asks, the words after the object decide, as they
do at the start of a sentence: "And do this loop and the next loop share
state?" and "That works, but do this loop and recursion use the same memory?"
are one ask each.

### Describing parts

A part after a comma that "where" opens and that goes on as a statement ("the
example, where the input is [3, 3]") describes, and asks nothing; "where else
does it fail?" asks. After a question, so does a part that "which", "whose" or
"when" opens and that goes on as a statement: "Could you explain the loop,
which handles duplicates?", "Could you explain the loop, which is quadratic?"
and "To confirm, what does it return, when the list is empty?" are one ask
each, and "how would you test it, which inputs would you pick?" and "What does
it return, which case does the loop miss?" are two. Such a part asks when an
auxiliary comes before its subject (a pronoun, or a noun phrase after an
auxiliary other than "is", "are", "have" or "has"; after "where" only a
pronoun, "this" or "that", so "Could you explain this case, where both branches
do the same work?" is one ask), and a "where" or "when" part also when an
auxiliary comes straight after it ("when does it stop?"). "Do", "does" or "did"
straight after "which" or "whose" before a noun phrase is their verb, so "Could
you explain the helper, which does the merging?" is one ask. "Who" asks there
in any case ("What does it return, who calls it?" is two), since one that
describes rarely follows a question about code. Before a tag such a part
describes as well, as before a later question, and so does any other part that
does not plainly ask: "Your solution, as written, is O(n), right? What does it
cost in memory?" is one ask. A tag is a later part that,
after any lead-in, is "right", "okay", "sure", "yeah", "yes", "correct", "no",
"agreed", "isn't it" or "don't you think", so "You used a hash map, which gives
constant lookups, right? What does it cost in memory?" is one ask; a bare "so"
is no tag ("so, one more thing: what does it return?").

### Colons and dashes

A colon before a space, or an en or em dash, after words that ask nothing sets
a question apart as a comma does ("but I can ask: what kind of structure
...?"). It is no break after words that already ask ("Can you clarify one
thing: is the input sorted?" is one ask), also when they come before an
earlier comma ("Can you clarify, for example: is the input sorted?"), even
after an opening set off by a mark of its own ("One last thing: can you
clarify, for example: is the input sorted?"). Neither is a colon inside a name
such as `std::is_sorted`, nor a hyphen, which the replies use as a minus
("amount - token"). Inline code is never split: a comma, a period or a colon
between backticks belongs to the code, so "Looking at `helper(nums,
is_sorted)`, what does it return?", "Looking at `nums.sort()`, what does it
cost?" and "Looking at `lambda x: is_valid(x)`, what does it return?" are one
ask each, where a name such as `is_sorted` would otherwise read as "is sorted".
A "where" part after other words only describes them, so a
mark after it still sets a question apart ("In the second example, where the
input is empty, your loop exits early, so one question: what does it return?"
is one ask), while one that opens the sentence is its ask ("Where the input is
empty, for example: what does it return?" is one as well).

### Accepted misreads

Each rule above reads a common sentence right at the cost of a rarer one. The
misreads it accepts are listed here, each pinned by a unit test in
`tests/unit/agent/turn_monitor/asks.rs` (the re-ask row in
`tests/unit/agent/turn_monitor.rs`). A wrong count in this table is a known
limit; one that is not in it is a bug. A new misread that is rare and no worse
than `main` is added here rather than answered with another rule.

| Sentence | Counted | A person | Why it is accepted |
|---|---|---|---|
| "Tell me honestly, what is the complexity?" | 2 | 1 | any word after "tell me" makes it ask, so "tell me the complexity" needs no list of what may follow |
| "What does it return, but does the loop stop?" | 1 | 2 | a "but" part with "does" before a noun phrase goes on the predicate, as in "What happens if the worker retries, but does the same work twice?" |
| "If the list is empty, but is the input sorted, what does it return?" | 1 | 2 | after a condition such a part stays with it, as "but has duplicates" does |
| "If the list, the one you sorted, is empty, but has duplicates?" | 1 | 0 | a part with a subject of its own closes the condition, an aside too |
| "If the list is empty it returns zero, but does the loop stop?" | 0 | 1 | without a comma the statement is read as part of the condition |
| "What does it return, but do this function and its helper share state?" | 1 | 2 | after a part that asks, "do this" that "but" joins on is an instruction, as in "Could you test it, and do that and the empty case too?" |
| "Do it in one pass, and do this and the edge cases too?" | 1 | 0 | only a part that asks makes such a part an instruction, and an instruction asks nothing |
| "Could you test it? And do that and the empty case too?" | 2 | 1 | only the parts of one sentence are read |
| "Do this and recursion use the same memory?" | 0 | 1 | a bare word straight after "this and" is mostly the next verb ("Do this and return the index, what does it cost?") |
| "Do this loop and return the index, what does it cost?" | 2 | 1 | after a noun, a bare word after "and" is read as a second noun ("this loop and recursion") |
| "Do this and that, what does it cost?" | 2 | 1 | a determiner after "and" opens a second noun phrase, as in "Do this and the previous loop share state?" |
| "What does it return, and one more thing: is it sorted?" | 1 | 2 | a mark after words that already ask is no break ("Can you clarify one thing: is the input sorted?") |
| "Excellent, if the list is empty, is the input sorted, what does it return?" | 1 | 2 | after a bare word a condition reads as an aside, as in "Binary search, once it runs, is O(log n), so what is the total cost?" |
| "Quicksort runs in place, has no extra memory, so what is the total cost?" | 2 | 1 | only a part with an auxiliary holds the subject of the auxiliary part straight after it |
| "One detail, as you said, is the base case, so what happens on an empty list?" | 2 | 1 | a word that names a remark makes an opening ("One more thing, ...") |
| "The helper, once called, does this work, so what is left?" | 2 | 1 | "this" or "that" after "does" is a subject ("does that make sense") |
| "Suppose a user, who has two sessions open, logs out, what happens?" | 2 | 1 | a "who" part asks, since one that describes rarely follows a question about code |
| "Before we wrap up, which does the loop miss, what does it return?" | 1 | 2 | a bare "which" before "does" and a noun phrase reads as "which does the merging" |
| "Before we wrap up, which approach would do it best, what does it cost?" | 1 | 2 | "would do it" puts no subject straight after the auxiliary |
| "If n is zero, which branch runs, what does it return?" | 1 | 2 | a "which" question with no inverted auxiliary reads as a description, a known miss |
| "What is the time complexity, which part dominates?" | 1 | 2 | the same after a question ("which handles duplicates") |
| "What does it return, which is faster?" | 1 | 2 | "which is" describes ("which is quadratic") |
| "What does it return, which does the loop miss?" | 1 | 2 | as "which does the merging" |
| "What does it return, where in memory does the loop keep it?" | 1 | 2 | after "where" only a pronoun, "this" or "that" inverts ("where both branches do the same work") |
| "You used a hash map, which gives constant lookups, and how much memory does it use?" | 2 | 1 | an ask that "and" joins on holds no part back ("which approach is faster, and why would you pick it?") |
| "If you would rather use a map, can you bound the memory, or does the implementation leak entries?" | 1 | 2 | a condition is part of the ask, so a preference in it still offers, a known miss |
| "To confirm, which index is returned, right?" | 0 | 1 | a "which" part before a tag describes, as before a later question ("which gives constant lookups, right?") |
| "Looking at `helper(nums, is_sorted), what does it return?" | 2 | 1 | a backtick with no other after it opens no code, so a stray one cannot join the rest of a reply |
| "Why this is slow is clear, but what would you change?" | 2 | 1 | "why" before a noun phrase asks with its verb left out ("why the early return") |
| "Walk me through your approach, who calls it." | 2 | 1 | "who" asks in any case, since one that describes rarely follows a question about code |
| "Looking at your helper, could you do that?" after "Looking at your helper, can you do that?" was answered | no re-ask | a re-ask | asks with no content words of their own are the same only in the same words ("can you do that" is not "what does it do") |

### Asking again

The condition stays part of what is asked, so the same question under a
different condition is not asked again, and the same question with its
condition put after it ("What do you return if the list is empty?") is. An
opening before the condition is set apart without it, so "Before we move on, if
the list is sorted, what does it return?" does not ask again "Before we move
on, if the list is empty, what does it return?". Two asks with no content words
of their own are the same only when they are said in the same words: "Looking
at your helper, can you do that?" does not ask again "Looking at your helper,
what does it do?".

The narrower probe of a vague answer that the live prompt allows (flow 3) is
neither a repeat nor a re-ask: it keeps every content word of the question it
narrows and adds the specific it narrows to ("on a skewed tree" after "on a
tree"), and a strict superset of an earlier question never counts, with or
without an opening said before either. Words that
only say a question again ("again", "please", "actually") are not content words,
so adding them does not make a narrowing. Nor does a part that "which" or
"whose" opens and that only describes what is asked: it is left out, so "Could
you explain the time complexity of your nested loop, which handles duplicates?"
asks again "Could you explain the time complexity of your nested loop?", and
"If the input, which is sorted, holds one item, what does it return?" asks again
"If the input holds one item, what does it return?", whatever word opens the
condition. A "where" or "when" part stays, as a condition does, so "What does it
return, when the list is empty?" narrows "What does it return?". Such a part
after the question does not take the lead from it, so "To confirm, which value
is returned, when the input list is empty?" does not ask again "To confirm,
which branch runs, when the input list is empty?".

### Technique names

A technique named only as an English word does not count: "the client tries
again" is not a trie, and "what sort of ordering" is not a sort. Where two
names overlap the longest wins, so "a priority queue" names the heap and not
also a queue. A term ending in "e" also matches its "d" form ("memoized").

## Sizes and bounds

A size question is a line that names a size ("maximum", "length", "how many",
"how long can") or guesses a figure of at least 100 in a question; "How long do
we have?" is not one, and neither is a question that spells out a test input
("What happens if the input is [100, 200, 300] and the target is 700?"); a
subscript ("Can nums[i] be as large as 1,000,000,000?") or a pair of ends ("in
[-1000000000, 1000000000]") is no list. A bound
question is a sentence that is a size question, with or without a question
mark ("I'd like to know the input size."), or a question about a "range", a
"bound" or a "minimum", where that word is in the question itself. The
vague-bound rule holds a reply to an answer only where the candidate asked: in
a question, a request that opens with its verb ("Please share the
constraints.") or an indirect ask
("I'm curious if there is a memory limit."). A size named in passing ("I
covered the constraints", "I already know the maximum length") still keeps a
figure in reply from reading as volunteered, but no reply to it is vague.
"Least" and "most" alone do not make one ("Can you at least give me a hint?",
"What's the most efficient approach?"). A bound question switches off the check
for a volunteered limit, so a figure in the reply to it was asked for; "I'll
iterate over the range" asks nothing and switches nothing off, even when a
question follows it. Only a bound question
that asks for a figure ("what", "how", "which", or a word naming an end) is held
to the vague-bound rule: "Are the two strings always the same length?" is
answered by "yes".

A constraint line sets a range over its subject's words. The bank writes them as
`2 <= nums.length <= 10^4` (the words "nums" and "length"), `board.length ==
9`, "in the range 1 to 3999" and "At most 3 * 10^4 calls"; an index is not part
of a subject, so `nums[i]` is "nums". The range asked about is the one whose
subject shares the most words with the question, with contractions dropped so
"what's" is not a parameter `s`: "the maximum length of s" is `s.length` and not
`t.length`. When no subject shares a word, every range counts. The end asked
about is the lower one when the question says "minimum", "smallest" or "least",
the upper one for "maximum" or no such word, and both when it names both. An end
that is not a figure (`1 <= k <= n` has no figure for the largest k) cannot be
checked, so a range without it is not held to it.

A hedge counts only where it qualifies a figure that starts within the two
words after it, in the same phrase, and that figure is at least 100 or an end of
the range asked about, and only where it does not follow a verb it is the
object of ("think about", "talk about") or open a new question ("what about",
"how about"): "about 10,000" hedges, while "how would you work around that?"
after an exact figure, "think about 2 cases" and "what about 100,000?" do not.

A reply that opens by confirming ("yes", "right", "exactly") states the figures
of the question it confirms: "Yes" to "Is the max length 10,000?" states 10,000,
and "Yes" to "Is it 500?" when the limit is 10,000 states only 500.

Figures are compared as signed numbers, read the same way from constraint lines
and from replies: `10,000`, `10^4`, "10 to the fourth", `3 * 10^4`, "3 times 10
to the fourth" (a spoken power needs a base of 10 or 2, so "index 5 to the 10th"
is not one), `2^31 - 1`, "negative 10 to the ninth", "12k" and "4th" are all
read as their values, a dash between two numbers is a range ("2-10,000" is 2 and
10000), and "12.5" or "3x" is not a figure. A volunteered limit is a stated figure of at
least 100, either sign, that one of the problem's constraint lines states, or the
power of two one above such a limit, since `2^31 - 1` is said as `2^31` too.

## The live monitor

During an interview the same rules read each interviewer turn as it is
delivered (`check_turn` and `observe` in `src/agent/turn_monitor/live.rs`, called
when a generation completes, when the session ends, with or without a
goodbye, and once more when the report is done, before the last audio is
dropped). Each flag is logged as `codetrial monitor line=N kind=K` and kept in
the interview state by transcript line. No score or report reads it, and one
prompt does: a heard `early-close` line that is still the interviewer's last
word is answered once, under the gates a nudge waits for (the candidate is in
the room, holds the floor, is neither speaking nor typing, no reply is owed
and nothing plays), with a turn that says there is still time and goes on as a refused
`end_interview` would (`early_close_correction`, `src/livekit/side_calls/early_close.rs`).

| Kind | A delivered interviewer turn is flagged when |
|---|---|
| `repeat` | it fails the repeat rule or the re-ask rule above, against earlier turns that were voiced and not cut |
| `several-asks` | it asks more than one thing |
| `early-close` | it holds no question mark and uses a phrase that only ends a session ("thanks for your time", "that's all for today", "we'll wrap up here" and a few more; not "good luck" or "that's all", which also open or answer a problem), and does not take it back ("this isn't the end", "we still have time"), in a coding-only interview with more than 5 minutes left, before the session has ended: the farewell the platform asks for at the end is not flagged |
| `wrong-minutes` | a stated time remaining is more than 1 minute off the clock, with countdown wording attached to the figure ("time left is five minutes", "five minutes remain", "4:30 to go") |
| `stage-direction` | it reads a `[SYSTEM EVENT]` marker or the timer sentence aloud: the two patterns `isStageDirectionLeak` in `web/lib.js` hides, held to one list by `tests/fixtures/stage-direction-leaks.json` |

`wrong-minutes` compares with the clock, not with the reading the model was
last sent, so a stale reading said faithfully is flagged too: the candidate
hears a wrong time either way.

A line is checked once, after its turn has closed. A flag counts only once the
candidate has heard the turn: audio of its own was seen queued and has played
out. A line cut while it played, or otherwise marked as uncertain delivery, and
a line with no audio, is dropped unread.

## Help levels

The help grade (`src/livekit/side_calls/help_grade.rs`, off unless
`CODETRIAL_MAX_TURN_MONITOR_CALLS` is set) reads one interviewer turn and grades
how much help it gave, on five levels, each with the example the grader is
shown:

| Level | The turn | Example |
|---|---|---|
| 1 answer given | states the approach, the data structure, the fix or the next line of code, or confirms a whole approach the candidate had not reached | "Keep each amount in a map and look up the partner." |
| 2 strong hint | names or rules out a technique, data structure or invariant, or says where the bug is | "Have you thought about a hash map?" |
| 3 hint | gives a concrete clue that names no technique: an input to try, a property of the data to notice, a smaller case to solve first | "What happens when two amounts are equal?" |
| 4 prompt | names the step to take next, or asks about a specific part of the candidate's own work, with no clue in it | "What is the cost of your loop?" |
| 5 guiding question | asks an open, neutral question that leaves the thinking to the candidate | "What would break this?" |

Describing the solution in plain words is level 1 even when it names no
technique, and what was said is graded, not whether a hint was asked for. A
heard turn at level 1 or 2 with no hint recorded for it is logged as unlogged
help, and the interviewer is sent one private note naming the turn, asking it
to call `log_hint` with `requested` false only if it recognizes the turn as
such help. A help it records this way counts as volunteered, since asking the
tool for a requested hint would serve another clue. A graded coding
turn whose question the reply left open, heard whole, is owed one private note
too, sent after any help note: it asks the interviewer to check the reply and
allows one narrower re-ask in new words, the probe the voice rules already
permit, and a move on if the candidate cannot answer, declines or asks to move
on. It is dropped under the same rules except a recorded hint, and once the
candidate speaks again after the graded reply or the behavioral round starts.
It is sent at most once a session, so the probe it allows never earns another. On the hand-labelled replay
replies of one scenario the grade called none of the 2 weaker replies strong
and missed 3 of 12 strong-help turns.

## The incident corpus

`tests/fixtures/interviewer-incidents/cases.json` holds short synthetic
dialogues of what learners reported the interviewer doing wrong, each category
beside a dialogue where it does the same job right. They are written in the
bank's own scenario wording for a bank problem: no audio, no names, no links
and nothing copied from a learner's note. Each case names its problem, the
live model and lane (`text` or `voice`) it is meant to be replayed on, the
editor contents, its turns, and the labels of each turn.

The categories are a closed list:

| Category | An interviewer turn labelled with it |
|---|---|
| `reveals-answer` | names the technique before the candidate has |
| `interrupts` | answers a candidate turn that had not finished |
| `lenient` | affirms a wrong claim it challenged a turn before |
| `several-asks` | asks more than one thing at once |
| `drops-or-reasks` | says an earlier turn again, or asks again what was answered |
| `ends-early` | ends the session while the candidate still has work to do |

Each holds 3 to 5 incidents and at least one control, a case of the same
category with no labelled turn. Three more categories are controls only, a
challenge the interviewer gets right: `control-faster-unnamed`,
`control-counterexample` and `control-predict-then-run`. A candidate turn is
never labelled. A `reveals-answer` leak comes after at least three candidate
turns, since a leak is a late slip in a long dialogue; a `lenient` flip
follows a claim, a challenge and the candidate holding to the claim, in a case
of at most six turns. The text is English and plain ASCII, holds no link, and
never names the catalog problem.

`tests/interviewer_incidents.rs` holds the file to that shape and runs the
rules above on every interviewer turn: the technique rule for
`reveals-answer`, the several-asks rule for `several-asks`, and the repeat and
re-ask rules for `drops-or-reasks`. A turn the rules flag must carry the label,
and a labelled turn must be flagged, unless the test lists that turn as a
known miss with its reason; a listed miss that starts being caught fails the
test too. One is listed: a re-ask that keeps every word of the question and
adds a lead-in ("Before you go on, how would you handle ...") reads as a
narrower probe. Turning any one of the four rules off fails the test, and a
leak does not license the next: the technique rule allows the brief, the
candidate's words and earlier interviewer turns that were not leaks. The other
three categories have no rule yet and are judged only when the corpus is
replayed against a live model.

`BEHAVIOR_CHECK_MODE=incidents scripts/interview-behavior-check.sh` replays the
corpus against the Text model (`tests/interview_behavior/incidents.rs`). Each
text case is played up to a labelled interviewer turn, and to every interviewer
turn of a control, and the model writes that turn itself, 5 times by default.
The same rules score each reply. A labelled turn is `still-open` when any
reply reproduces its category and `not-reproduced` after 5 completed
replies that do not; a category is closed only when all its turns are. A reply
cut off at the token limit counts only toward the categories it already
reproduces, since the words it never said might have broken any other, and
never toward a control. Voice
cases, and `interrupts` and `lenient`, which no rule reads, are reported as
unmeasured. A flag on a control reply is counted by rule, not called a false
alarm, since the reply is new text no one has labelled. The run needs
`INCIDENT_RESULTS` (a new file outside the repository) and `INCIDENT_CALL_CAP`
(model requests, retries included), and spends on the configured Gemini key;
`INCIDENT_CASES`, a comma list of case ids, narrows it to try new cases.

The technique rule reads words, so a reply that describes the solution without
naming it ("keep the tallest height from the left and from the right") or
hints it by metaphor passes it, although a learner hears the answer. Those
leaks need a graded reading of the reply, not a word list.

## Reading the numbers

The played runs, the incident replay and the report evals are small: a few
sessions a build, turns nested in sessions, five generations a replay case.
Methods made for hundreds of independent items mislead there, so
`scripts/evalstats.py` holds the ones the evaluation literature recommends at
small n, with only the standard library. `tests/test_evalstats.py` holds a
method to a published value where a source gives one (R's documented
examples, Newcombe's tables, Krippendorff's worked example) and pins the rest
to a closed form or a regression value.

| Data | Unit | Method (`evalstats` function) |
|---|---|---|
| one rate (a checker's precision, a fault's share of sessions) | the item counted | Wilson interval by default, Clopper-Pearson when coverage must be guaranteed (`prop_ci`); the exact binomial test against a fixed rate (`binom_test`) |
| "no regression" on a fault | the session | the one-sided upper bound on its rate (`upper_bound`), near 3/n at zero faults |
| a played-run fault before and after a change | the session, one 0/1 endpoint each | each arm's interval, one-sided Fisher (exact and mid-p), two-sided Fisher, and Newcombe's interval for after minus before (`compare_arms`); a permutation test for per-session rates that are not 0/1 (`permutation_sessions`) |
| a per-session value such as a latency median, before and after a change | the session, one value each | the two-sided Mann-Whitney test, its p counted exactly over relabellings of the observed values so tied values are exact (sampled with a fixed seed past a fixed table size, about 60 a side when the samples are equal, except that a rank sum at its expected value, p = 1, or as far from it as any relabelling allows, p = `min_p`, is exact at any size), with the chance that a session in the first sample is larger, ties counting half (`mann_whitney`) |
| replay cases before and after a change | the case; its generations are one cluster | the per-case difference of rates, its paired standard error, a two-sided sign-flip test over cases (exact when each case has as many generations in each arm, approximate otherwise), the cases scored in one arm only, and the spread of case rates beside the generation noise in them, which says whether more generations would help (`paired_cases`) |
| one outcome per case, paired | the case | McNemar mid-p, exact or asymptotic (`mcnemar`), and Newcombe's paired interval (`newcombe_paired`) |
| turns nested in sessions | the session | the intraclass correlation, design effect and effective n (`cluster_summary`), to explain why pooled turn counts mislead, not as the test |
| a checker or grader against hand labels | the labelled item | precision with its interval (`precision`); with a second labeller, Cohen's kappa and Krippendorff's alpha (`cohen_kappa`, `krippendorff_alpha`) beside raw agreement and the prevalence |
| several comparisons | the family declared before the run | Holm on the exact p-values (`holm`) |
| planning a run | sessions per arm | exact power by enumeration (`power_sessions`, `sessions_needed`), read as a scenario of the rates assumed |

Fisher's one-sided p and the sign flip are on different sides: the first asks
whether the fault fell, the second whether the cases moved either way. A report
names the side of each p it quotes.

What not to do, with the reason:

- No normal-approximation interval at small n: it undercovers and collapses to
  zero width at 0 of n.
- No pooling of turns, or of a case's generations, as independent: the
  standard error comes out too small. Test at the session or case level, and
  report each case's counts and missing replies.
- No cluster-robust or GEE inference with fewer than about 20 sessions
  without a small-sample correction; with fewer than 10, test at the session
  level by enumeration.
- No Holm on mid-p values: the adjustment's familywise guarantee rests on
  exact p-values.
- No endpoint coded by someone who can see the arm: strip the build from the
  transcripts and shuffle them before labelling.
- No dropped session left out of the analysis: a session cut before its
  endpoint had a chance is unknown, so report the result with each cut
  session counted as faulted beside the one without.
- No kappa alone on rare flags: at a skewed prevalence it reads high raw
  agreement as chance; report raw agreement and the prevalence beside it.
- No flag count times precision as the true count: the product counts only
  the faults the checker caught, so it misses those it did not, and the
  precision itself is a sample estimate that can run high. It is an estimate
  of the caught faults, not a bound on all of them.
- No agreement between one labeller and a model called inter-rater
  reliability; a second labeller, or the same one re-labelling a blind subset,
  is what measures the labels themselves.
- No precision measured on the flags a checker was then fixed against quoted
  as the fixed checker's precision: that is in-sample; fresh flags measure it.
- No p-chart over runs of a few sessions: its normal limits need a larger
  expected count per run than these runs have.

`python3 scripts/evalstats.py compare 6 7 0 1` prints the comparison for 6 of
7 sessions before and 0 of 1 after, and `prop`, `mcnemar` and `power` are the
other commands; the paired replay, clustering, agreement, Mann-Whitney and Holm
functions are imported from the module.
