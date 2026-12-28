//! The transcript as the report and the prompts read it: the bounded tail, the
//! turns the speech recognizer could not make out, and the speaker prefixes;
//! and as it is written: a spoken turn assembled from its fragments, and which
//! interviewer lines were delivered for certain.

// This module reads the hub's imports and types through `use super::*`.
#[cfg_attr(
    not(test),
    expect(
        clippy::wildcard_imports,
        reason = "the module reads its hub through super::*"
    )
)]
use super::*;

/// How much conversation the report prompt may carry. A 90-minute interview
/// runs to roughly 40k characters of speech, so this never fires for a real
/// session; it exists so a pathological one cannot grow the prompt without a
/// ceiling. The tail is what matters to a grader: the closing reasoning, not
/// the opening pleasantries.
///
/// Bytes, because that is what bounds the request. A transcript in a language
/// that spends three bytes a character therefore carries fewer characters, not
/// more bytes than it can afford.
pub const MAX_TRANSCRIPT_BYTES: usize = 60_000;

/// Joins the session transcript for the report prompt, keeping the most recent
/// entries when the whole thing would not fit.
pub fn transcript_for_report(lines: &[String]) -> String {
    transcript_tail(&mark_unrecognized_turns(lines), MAX_TRANSCRIPT_BYTES)
}

/// Whether `transcript_for_report` leaves out the opening of these lines.
/// Asked of the lines rather than of the text it returns, which carries the
/// candidate's own words and so can spell the omission notice itself.
pub(crate) fn report_transcript_cut(lines: &[String]) -> bool {
    tail_start(&mark_unrecognized_turns(lines), MAX_TRANSCRIPT_BYTES) > 0
}

/// What an assessment reads in place of a candidate turn the recognizer did
/// not return as English. The report prompt names it, so a change here that
/// left the prompt describing the old marker fails
/// `prompts_match_frozen_fixture`.
pub const UNRECOGNIZED_TURN: &str = "(this turn was not recognized as English and is left out)";

/// `lines` with every candidate turn written mostly in a non-Latin script
/// replaced by `UNRECOGNIZED_TURN`, for the passes that assess the candidate.
///
/// The interview is in English, so such a turn is the recognizer's output
/// rather than what the candidate said: fluent Mandarin about clothing sizes
/// came back for an English answer about delimiters. Shown the text, the
/// report model cited it, and once told not to, still rewrote it into an
/// improvement about staying on topic, however each wording was refused. A
/// turn it never reads cannot be coached. The live interviewer, the replay and
/// the stored transcript keep what the recognizer produced; only assessment is
/// spared it.
///
/// Most of the letters, not any: a sentence that quotes a string in another
/// script is still English, and accented Latin is still Latin. English that
/// the recognizer turned into Spanish or into unrelated English stays, and the
/// prompts' uncertainty rules are what cover it.
pub fn mark_unrecognized_turns(lines: &[String]) -> Vec<String> {
    lines
        .iter()
        .map(|line| {
            if is_unrecognized_turn(line) {
                format!("{CANDIDATE_SPEAKER}: {UNRECOGNIZED_TURN}")
            } else {
                line.clone()
            }
        })
        .collect()
}

/// Whether the candidate has said anything the recognizer did not return
/// mostly in a non-Latin script. A turn `mark_unrecognized_turns` hides is not
/// evidence that the discussion of the exercise has begun.
pub(crate) fn has_recognized_candidate_turn(lines: &[String]) -> bool {
    lines
        .iter()
        .any(|line| candidate_speech(line).is_some_and(|speech| !mostly_non_latin(speech)))
}

/// Whether a learner's speech, without a speaker prefix, is one
/// `mark_unrecognized_turns` would hide. Task mode keeps its turns by id rather
/// than as transcript lines, so it asks of the text alone.
pub(crate) fn is_unrecognized_speech(speech: &str) -> bool {
    mostly_non_latin(speech)
}

/// What an assessment reads for a learner's speech without a speaker prefix:
/// the speech itself, or `UNRECOGNIZED_TURN` for one `mark_unrecognized_turns`
/// would hide.
pub(crate) fn assessed_speech(speech: &str) -> &str {
    if mostly_non_latin(speech) {
        UNRECOGNIZED_TURN
    } else {
        speech
    }
}

/// Whether `line` is a candidate turn `mark_unrecognized_turns` hides.
pub(super) fn is_unrecognized_turn(line: &str) -> bool {
    candidate_speech(line).is_some_and(mostly_non_latin)
}

/// What the candidate said in `line`, if it is their turn.
fn candidate_speech(line: &str) -> Option<&str> {
    speaker_speech(line, CANDIDATE_SPEAKER)
}

/// What `speaker` said in `line`, if it is their turn.
pub(crate) fn speaker_speech<'a>(line: &'a str, speaker: &str) -> Option<&'a str> {
    line.strip_prefix(speaker)
        .and_then(|rest| rest.strip_prefix(": "))
}

/// More than two non-Latin letters as well as a majority, so a turn that is
/// only a symbol the question is about, "theta" come back as a Greek letter,
/// survives: the prompts call that Unicode, not a recognition error, and a
/// hidden turn gives them nothing to apply it to. The sentence-length turns the
/// recognizer invents carry many more.
fn mostly_non_latin(speech: &str) -> bool {
    let (latin, other) = speech
        .chars()
        .filter(|character| character.is_alphabetic())
        .fold((0usize, 0usize), |(latin, other), character| {
            // ASCII, Latin-1 and Latin Extended-A/B, and Latin Extended
            // Additional, where Vietnamese lives.
            if character.is_ascii_alphabetic()
                || ('\u{00C0}'..='\u{024F}').contains(&character)
                || ('\u{1E00}'..='\u{1EFF}').contains(&character)
            {
                (latin + 1, other)
            } else {
                (latin, other + 1)
            }
        });
    other > latin && other > 2
}

/// The newest entries that fit in `budget` bytes, joined.
///
/// `budget` bounds the entries, and `EARLIER_OMITTED` is added above them when
/// any were dropped, so a trimmed tail is that much longer than the budget.
/// The same trade as `code_head`: the notice is what stops the reader taking
/// the opening as missing, and paying for it in dropped conversation would be
/// the wrong economy.
///
/// Two callers want the same tail against different ceilings: the report prompt
/// above, and the briefing a cold-restarted interviewer is rebuilt from. The
/// beginning is the least useful part to lose in both, and the notice below is
/// what stops either reader from taking the opening as missing rather than
/// dropped. Empty in, empty out: naming that case is the caller's, because a
/// report says nothing about it and a restart has to.
///
/// A reader that then marks these lines read uses `spoken_tail` instead: a line
/// dropped here would never be read.
pub fn transcript_tail(lines: &[String], budget: usize) -> String {
    let start = tail_start(lines, budget);
    let mut kept = lines[start..]
        .iter()
        .map(String::as_str)
        .collect::<Vec<_>>();
    if start > 0 {
        // One line can outrun the whole budget on its own. Dropping it would
        // answer a cold restart with nothing but the notice, so keep the end of
        // it: that is the part the conversation stopped in the middle of.
        if kept.is_empty() {
            kept.push(tail_within(&lines[start - 1], budget));
        }
        kept.insert(0, EARLIER_OMITTED);
    }
    kept.join("\n")
}

/// `transcript_tail` for a reader that quotes a speaker: the newest line that
/// does not fit whole gives its end to the room left, under its speaker's name,
/// so a long answer is not lost to the short reply after it. A platform marker
/// is left out instead: its end alone would read as the speaker's words.
///
/// A reader that marks what it was given as read uses this one.
pub(crate) fn spoken_tail(lines: &[String], budget: usize) -> String {
    let start = tail_start(lines, budget);
    let Some(cut) = start.checked_sub(1).map(|at| &lines[at]) else {
        return lines.join("\n");
    };
    let whole = &lines[start..];
    let used = whole.iter().map(|line| line.len() + 1).sum::<usize>();
    let speaker = cut.find(": ").map_or(0, |colon| colon + 2);
    let room = (budget - used).saturating_sub(speaker + 1);
    let ending = match &cut[speaker..] {
        UNRECOGNIZED_TURN | CANCELLED_INTERVIEWER_OUTPUT => "",
        speech => tail_within(speech, room),
    };
    let mut kept = vec![EARLIER_OMITTED.to_string()];
    if !ending.is_empty() {
        kept.push(format!("{}{ending}", &cut[..speaker]));
    }
    kept.extend_from_slice(whole);
    kept.join("\n")
}

/// What stands in for the lines a bounded tail dropped, so a reader takes the
/// opening as cut rather than missing.
pub(crate) const EARLIER_OMITTED: &str = "(earlier conversation omitted)";

/// The first of the whole lines `transcript_tail` keeps, each paid for with
/// its separator. A cold restart asks this rather than counting for itself,
/// so what it believes the replacement can see is what the replacement is
/// shown.
pub(super) fn tail_start(lines: &[String], mut budget: usize) -> usize {
    for (index, line) in lines.iter().enumerate().rev() {
        match budget.checked_sub(line.len() + 1) {
            Some(remaining) => budget = remaining,
            None => return index + 1,
        }
    }
    0
}

/// The longest suffix of `line` that starts on a character boundary and fits in
/// `budget` bytes.
///
/// Written as that sentence rather than as a walk from `len - budget`, which is
/// the same answer arrived at by arithmetic that has two ways to be wrong: a
/// step in the other direction also lands on a boundary and quietly returns
/// more than `budget`, and a step that fails to advance never terminates. The
/// suffix a candidate speaking a three-byte-per-character language gets is up
/// to two bytes shorter than one speaking ASCII, which is the cost of the slice
/// being valid.
pub(super) fn tail_within(line: &str, budget: usize) -> &str {
    line.char_indices()
        .map(|(start, _)| &line[start..])
        .find(|suffix| suffix.len() <= budget)
        .unwrap_or("")
}

/// What Gemini's transcription emits where the audio carried no such word.
///
/// One string rather than a list, because one is what has actually been
/// observed and a list invites guesses about what else might show up. It
/// reaches the candidate's own live transcript and the report prompt, so it is
/// dropped at the point the turn is assembled rather than at either reader.
const TRANSCRIPTION_ARTIFACT: &str = "#hashtag";

/// The assembled turn as it should be shown and written down.
///
/// Cleaned here and never in [`SpeakerTurn::text`]'s accumulator: fragments
/// have to concatenate exactly as they arrived, and the artifact can arrive
/// split across two of them, so a per-fragment filter would miss it and a
/// per-fragment trim would glue words together.
///
/// The `#` guard is the whole test for "is there anything here to clean", and
/// it is deliberately loose: "C#" trips it, and so does any other octothorpe a
/// candidate says out loud. All that costs is that runs of spaces in such a
/// line come back as single spaces, which nobody reading an interview
/// transcript can tell. Splicing the token out by byte offset would preserve
/// them exactly and buys nothing for the length it adds.
fn spoken_text(text: &str) -> String {
    let text = text.trim();
    if !text.contains('#') {
        return text.to_string();
    }
    text.split_whitespace()
        .filter(|word| {
            // Trailing punctuation only: the leading `#` is what separates the
            // artifact from "hashtag" said out loud, and from the "hash map"
            // and "hash table" a candidate says all interview.
            !word
                .trim_end_matches(|c: char| c.is_ascii_punctuation())
                .eq_ignore_ascii_case(TRANSCRIPTION_ARTIFACT)
        })
        .collect::<Vec<_>>()
        .join(" ")
}

/// One speaker's turn, assembled from the fragments Gemini emits as it
/// recognizes speech.
///
/// Publishing each fragment as its own finished segment is what forced the
/// browser to guess where sentences began, and it left the report prompt
/// reading a stack of one-clause lines. The agent is the only place that knows
/// where a turn ends, so it accumulates here: the segment id stays stable for
/// the whole turn, the published text is cumulative, and [`finish`] closes it.
///
/// [`finish`]: SpeakerTurn::finish
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct SpeakerTurn {
    index: u64,
    text: String,
    line: Option<usize>,
}

impl SpeakerTurn {
    /// Adds a fragment to this turn and to the session transcript, replacing
    /// the line the turn already owns rather than appending another one.
    /// Returns the whole turn so far, which is what gets published once it has
    /// words.
    pub fn record(
        &mut self,
        transcript: &mut Vec<String>,
        speaker: &str,
        fragment: &str,
    ) -> String {
        // Concatenated exactly as received. Gemini emits transcription as
        // incremental pieces that already carry their own leading spaces and
        // may split mid-word, so inserting a separator turns "Hey, I'm" + ",
        // so" into "Hey, I'm , so" and "Hel" + "lo" into "Hel lo". Only the
        // assembled turn is cleaned.
        //
        // A turn is one transcript line, and every prompt that quotes the
        // transcript relies on each line opening with its speaker. A break
        // inside the recognized text would start a line with whatever the
        // candidate said, which is how a spoken fence marker would close an
        // untrusted block, so breaks become spaces as each fragment arrives.
        self.text.extend(fragment.chars().map(|character| {
            if value::breaks_a_prompt_line(character) {
                ' '
            } else {
                character
            }
        }));
        let spoken = spoken_text(&self.text);

        // A turn that is nothing but artifact has not said anything yet.
        // Opening a line for it puts a speaker with no words into the report;
        // the line opens when the first real word arrives, which for a split
        // token is the next fragment.
        if spoken.is_empty() {
            return spoken;
        }
        let line = format!("{speaker}: {spoken}");
        match self.line {
            Some(index) => transcript[index] = line,
            None => {
                self.line = Some(transcript.len());
                transcript.push(line);
            }
        }
        spoken
    }

    /// The start of what this speaker has said in the turn so far.
    ///
    /// For the log only, and bounded: a full turn in a log line is not
    /// diagnosable, and the start is where the words that caused a cut are.
    /// Taken from the cleaned turn: room noise arrives as the transcription
    /// artifact, and quoting it would make a cut with no words read as one
    /// with words.
    pub fn head(&self, max: usize) -> String {
        self.text().chars().take(max).collect()
    }

    /// Stable for the life of one turn, so the browser patches one row instead
    /// of appending a new one per fragment.
    pub fn segment_id(&self, speaker: &str) -> String {
        format!("{speaker}-{}", self.index)
    }

    /// Which transcript line this turn owns, which is also when it started
    /// speaking relative to the other speaker. `None` until the turn has said
    /// a real word.
    pub fn transcript_line(&self) -> Option<usize> {
        self.line
    }

    /// Whether this turn has said anything. Asked of the cleaned text, because
    /// a turn holding only an artifact published no segment and owes no line.
    pub fn is_open(&self) -> bool {
        !self.text().is_empty()
    }

    pub fn text(&self) -> String {
        spoken_text(&self.text)
    }

    /// Ends the turn. The next fragment starts a new segment id and a new
    /// transcript line.
    ///
    /// Clearing and advancing are separate questions. Anything at all has to be
    /// cleared or it concatenates into the next turn, but only a turn that
    /// reached the transcript gives up its id: one that was nothing but
    /// artifact never published a segment under it.
    pub fn finish(&mut self) {
        if self.text.is_empty() {
            return;
        }
        if self.is_open() {
            self.index += 1;
        }
        self.text.clear();
        self.line = None;
    }
}

/// Local cancellation evidence is separate from recognition text: raw text
/// still establishes who supplied an idea first, but not whether it was heard.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct InterviewerDelivery {
    pub(crate) uncertain: std::collections::BTreeSet<usize>,
    pub(super) current: Option<usize>,
    pending_audio: Option<std::time::Instant>,
    queued: std::collections::BTreeMap<usize, std::time::Instant>,
    /// Last playout deadline per line, kept until the live monitor checks it.
    pub(super) unobserved_audio: std::collections::BTreeMap<usize, std::time::Instant>,
    /// While open, every fragment is marked as possibly cut output.
    window: Option<FragmentWindow>,
    /// The marked line that fragments in the open window may still extend.
    /// Every other marked line is sealed; see `accepts`.
    extendable: Option<usize>,
}

/// How long fragments after a cut stay marked.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum FragmentWindow {
    /// A running generation was cut: its fragments can still arrive, up to
    /// the next completion.
    UntilCompletion,
    /// Completed output was cut while queued: transcription trails audio, so
    /// a fragment arriving before the next generation's audio may be its tail.
    UntilNextAudio,
}

/// What a local cut stopped, as `cut_off_turn` and the stale playout drop
/// see it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum DeliveryCut {
    /// Nothing was generating or still queued: nothing is marked.
    Idle,
    /// Output that had completed was still queued, or its transcription was
    /// still arriving.
    Playout,
    /// A generation was cut while it was still producing output.
    Generation,
}

impl InterviewerDelivery {
    /// Whether audio queued for `line` is still to play at `now`.
    pub(crate) fn is_playing(&self, line: usize, now: std::time::Instant) -> bool {
        self.queued.get(&line).is_some_and(|end| *end > now)
    }

    /// When the audio queued for `line` since the live monitor last looked
    /// ends, taken so the next look starts from nothing.
    pub(crate) fn take_unobserved_audio(&mut self, line: usize) -> Option<std::time::Instant> {
        self.unobserved_audio.remove(&line)
    }

    /// Forgets the audio queued for every line in `checked`, the lines the
    /// live monitor has read.
    pub(crate) fn forget_unobserved_audio(&mut self, checked: &std::collections::BTreeSet<usize>) {
        self.unobserved_audio
            .retain(|line, _| !checked.contains(line));
    }

    pub(crate) fn transcript(&mut self, line: usize) {
        self.current = Some(line);
        if self.window.is_some() {
            self.uncertain.insert(line);
            self.extendable = Some(line);
        }
        if let Some(deadline) = self.pending_audio.take() {
            self.audio(deadline);
        }
    }

    /// Whether an open interviewer line may take another fragment. A cut
    /// seals the line it marks, and so does the end of the window that marked
    /// it: words after either belong on a new line, never inside text every
    /// model reader omits.
    pub(crate) fn accepts(&self, line: usize) -> bool {
        !self.is_uncertain(line) || self.extendable == Some(line)
    }

    pub(crate) fn is_uncertain(&self, line: usize) -> bool {
        self.uncertain.contains(&line)
    }

    /// Whether any line from `start` on is marked.
    pub(crate) fn any_uncertain_from(&self, start: usize) -> bool {
        self.uncertain.range(start..).next().is_some()
    }

    pub(crate) fn audio(&mut self, deadline: std::time::Instant) {
        // Completed output has no audio left to send, so audio after a cut of
        // it belongs to the next generation, whose words open their own line.
        if self.window == Some(FragmentWindow::UntilNextAudio) {
            self.window = None;
            self.extendable = None;
        }
        if self.current.is_some_and(|line| !self.accepts(line)) {
            self.current = None;
        }
        self.prune(std::time::Instant::now());
        if let Some(line) = self.current {
            self.unobserved_audio.insert(line, deadline);
            self.queued.insert(line, deadline);
        } else {
            self.pending_audio = Some(deadline);
        }
    }

    /// Forgets lines whose audio has finished playing by `now`: audio that
    /// ends at a cut was heard.
    fn prune(&mut self, now: std::time::Instant) {
        self.queued.retain(|_, end| *end > now);
    }

    /// A generation completed. It ends a generation cut's window, but not a
    /// playout cut's: a completion with no audio says nothing about whether
    /// the cut output's trailing words are still to come.
    pub(crate) fn complete(&mut self) {
        self.current = None;
        self.pending_audio = None;
        if self.window == Some(FragmentWindow::UntilCompletion) {
            self.window = None;
            self.extendable = None;
        }
    }

    /// The provider socket was replaced: nothing the old one generated can
    /// arrive on the new one, so every window ends.
    pub(crate) fn replace(&mut self) {
        self.complete();
        self.window = None;
        self.extendable = None;
    }

    /// Marks every line with audio still queued, and the open line when
    /// something was cut: without word alignment its words may describe the
    /// cut output. Nothing generating and nothing queued marks nothing.
    pub(crate) fn cancel(&mut self, cut: DeliveryCut, now: std::time::Instant) {
        self.prune(now);
        self.uncertain
            .extend(std::mem::take(&mut self.queued).into_keys());

        if let Some(line) = self.current.take()
            && cut != DeliveryCut::Idle
        {
            self.uncertain.insert(line);
        }
        self.unobserved_audio
            .retain(|line, _| !self.uncertain.contains(line));
        self.pending_audio = None;
        self.extendable = None;
        match cut {
            DeliveryCut::Idle => {}
            DeliveryCut::Playout => {
                if self.window != Some(FragmentWindow::UntilCompletion) {
                    self.window = Some(FragmentWindow::UntilNextAudio);
                }
            }
            DeliveryCut::Generation => self.window = Some(FragmentWindow::UntilCompletion),
        }
    }
}

impl RuntimeState {
    /// The transcript as model readers see it, borrowed when nothing is
    /// marked.
    pub(crate) fn delivery_transcript(&self) -> std::borrow::Cow<'_, [String]> {
        if !self.interviewer_delivery.any_uncertain_from(0) {
            return std::borrow::Cow::Borrowed(&self.transcript);
        }
        self.transcript
            .iter()
            .enumerate()
            .map(|(index, line)| {
                if self.interviewer_delivery.is_uncertain(index) {
                    format!("{INTERVIEWER_SPEAKER}: {CANCELLED_INTERVIEWER_OUTPUT}")
                } else {
                    line.clone()
                }
            })
            .collect()
    }
}
