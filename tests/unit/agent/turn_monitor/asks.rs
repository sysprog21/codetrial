//! How many questions one reply asks: `count_asks` against the replies each
//! rule must tell apart, clause by clause.

use super::super::count_asks;
#[test]
fn asks_are_counted_by_clause_not_by_question_mark() {
    assert_eq!(
        count_asks("What's the edge case, and what's the complexity?"),
        2
    );
    assert_eq!(
        count_asks("What is the time complexity and what is the space complexity?"),
        2
    );
    assert_eq!(count_asks("What are the time and space costs?"), 1);
    assert_eq!(
        count_asks("Which input is sorted and has no duplicates?"),
        1
    );
    assert_eq!(count_asks("Which input is sorted and is a palindrome?"), 1);
    assert_eq!(
        count_asks("Which implementation is sorted and has a stable order?"),
        1
    );
    assert_eq!(count_asks("What is the bound and can you improve it?"), 2);
    assert_eq!(count_asks("What happens and why?"), 1);
    assert_eq!(
        count_asks("What breaks on empty input and what does it return?"),
        2
    );
    assert_eq!(count_asks("Explain how and why it works."), 1);
    assert_eq!(
        count_asks("What does the loop do and what terminates it?"),
        2
    );
    assert_eq!(
        count_asks("Would you like to walk through an example, or are you ready to test it?"),
        1
    );
    assert_eq!(count_asks("What is the bound, or can you improve it?"), 2);
    assert_eq!(
        count_asks(
            "How would your code handle the example, where the input is [3, 3] and the target is 6?"
        ),
        1
    );
    assert_eq!(count_asks("How does it work, where does it fail?"), 2);

    // A last sentence without a mark is read as well, and a word that opens an
    // ask just before "and" keeps the ask whole.
    assert_eq!(count_asks("Is it sorted? Walk me through the loop"), 2);
    assert_eq!(
        count_asks("Can you explain and then walk me through the loop?"),
        1
    );

    // Neither rule swallows a real second ask.
    assert_eq!(
        count_asks(
            "What is the time bound? We can discuss space later, or can you give that bound now?"
        ),
        2
    );
    assert_eq!(
        count_asks("Does the queue ever overflow, or can a reader also see stale data?"),
        2
    );
    assert_eq!(
        count_asks("How much memory do you allocate, when exactly do you release it?"),
        2
    );
    assert_eq!(count_asks("How does it work, where else does it fail?"), 2);
    assert_eq!(
        count_asks("I can show you how to do it, or would you like something else?"),
        1
    );
    assert_eq!(
        count_asks(
            "Does it handle inputs like these, or can you give me the space complexity too?"
        ),
        2
    );
    assert_eq!(
        count_asks("How large is the buffer, where in memory is it allocated?"),
        2
    );
    assert_eq!(
        count_asks(
            "Can you trace execution to the breakpoint, where it is safe to inspect the buffer?"
        ),
        1
    );
    assert_eq!(
        count_asks("Would you like to run it now, or - well - would you rather move on?"),
        1
    );
    assert_eq!(
        count_asks("When you know the format and how to parse it, what do you validate first?"),
        1
    );
    assert_eq!(
        count_asks(
            "Can you explain the difference between what the test expects and what the function returns?"
        ),
        1
    );
    assert_eq!(count_asks("Good. Tell me the complexity."), 1);
    assert_eq!(
        count_asks("Okay, so what if the list is empty? How does your loop handle it?"),
        2
    );
    assert_eq!(
        count_asks("If the list is empty, what do you return? How much space do you need?"),
        2
    );
    assert_eq!(count_asks("If the list is empty, return zero."), 0);
    assert_eq!(
        count_asks("When the list is empty, what do you return?"),
        1,
        "a condition and its ask are one ask"
    );
    assert_eq!(count_asks("Sounds good, go ahead and code it up."), 0);
    assert_eq!(count_asks("Take your time and walk me through it."), 0);
    assert_eq!(count_asks("Walk me through it with the first example."), 1);

    // A phrase that asks takes a question after its comma as a second ask, as a
    // question does; "tell me" alone only leads the question in, and any word
    // after it, an adverb too, makes it ask.
    assert_eq!(
        count_asks("Tell me the time complexity, what is the space complexity?"),
        2
    );
    assert_eq!(count_asks("Walk me through the loop, what is its cost?"), 2);
    assert_eq!(count_asks("Tell me, what is the complexity?"), 1);
    assert_eq!(
        count_asks("Before we wrap up, tell me, what is the space complexity?"),
        1
    );
    assert_eq!(count_asks("What is the complexity, tell me?"), 1);
    assert_eq!(count_asks("Tell me honestly, what is the complexity?"), 2);

    // The words must be the phrase's own: an aside after its comma gives it
    // none, and a lead-in before it, even with a comma, leaves it where the
    // clause begins.
    for question in [
        "Tell me, in your own words, what does the function return?",
        "Tell me, for the empty list, what does it return?",
        "Tell me, in the worst case, how many comparisons does it make?",
        "Okay, tell me, in your own words, how does the loop stop?",
        "Walk me, in your own words, through the loop, what does it return?",
        "Tell me, honestly, what is the complexity?",
    ] {
        assert_eq!(count_asks(question), 1, "{question}");
    }

    // A bare phrase with an aside asks nothing, as any other opening that asks
    // nothing, so the first question after it leads and a second one counts.
    for question in [
        "Tell me, in your own words, what does the function return, how much memory does it use?",
        "Tell me, briefly, what is the time complexity, what is the space complexity?",
        "Tell me, in your own words, is the loop linear, does it handle duplicates?",
        "Tell me, what does the function return, how much memory does it use?",
        "In your own words, what does the function return, how much memory does it use?",
        "So tell me, in your own words, is the loop linear, does it handle duplicates?",
    ] {
        assert_eq!(count_asks(question), 2, "{question}");
    }
    for question in [
        "Okay, tell me the time complexity, what is the space complexity?",
        "So tell me the time complexity, what is the space complexity?",
        "Tell me the time complexity, in the worst case, what is the space complexity?",
        "If the list is empty, then tell me the return value, what is the cost?",
    ] {
        assert_eq!(count_asks(question), 2, "{question}");
    }

    // An instruction opened by "do that" asks nothing, so the question after an
    // aside behind it is the one ask.
    assert_eq!(
        count_asks("Do that, what we call a sweep, how long does it take?"),
        1
    );

    // A question says "do this" or "do that" before a plural subject: two noun
    // phrases joined, the second with a determiner, or a bare noun such as a
    // technique's name after an object with a noun of its own, or a possessive.
    // The subject ends at a word that opens no noun phrase, a possessive is
    // read only straight after the noun, and a lead-in, a word that opens an
    // ask or an ask phrase after "and" opens no noun phrase. A bare word
    // straight after "this and" or "that and" is an instruction's next verb.
    for question in [
        "Do this function and its helper both mutate the list?",
        "Do this and the previous loop share state?",
        "Do this function's callers mutate the list?",
        "Do this function or its callers mutate the list?",
        "Do this approach and binary search give the same result?",
        "Do this version and quicksort have the same worst case?",
        "Before we wrap up, do this loop and recursion use the same memory?",
        "Do that for the left half and the right half, what does it cost?",
        "Do that so it's faster, what is the cost?",
        "Do that and then, what changes?",
        "Do this and explain why, what does it cost?",
        "Do that and tell me, what changes?",
        "Do this and return the index, what does it cost?",
        "Do that and check the edge case, what changes?",
    ] {
        assert_eq!(count_asks(question), 1, "{question}");
    }

    // The costs: a compound subject with a bare "this" reads as an instruction,
    // and an instruction whose object has a noun of its own before its next
    // verb, or a determiner alone after "and", reads as a question.
    assert_eq!(count_asks("Do this and recursion use the same memory?"), 0);
    for question in [
        "Do this loop and return the index, what does it cost?",
        "Do this and that, what does it cost?",
    ] {
        assert_eq!(count_asks(question), 2, "{question}");
    }

    // A bare word after "and" is no second subject when it is a lead-in or
    // opens an ask, so these stay an instruction and its question.
    for question in [
        "Do this loop and then return the index, what does it cost?",
        "Do this loop and explain the index, what does it cost?",
        "Do this loop and walk me through the index, what does it cost?",
    ] {
        assert_eq!(count_asks(question), 1, "{question}");
    }
    for question in [
        "Do this loop and the next loop share state? What happens on empty input?",
        "Do this loop and recursion use the same memory? What about time?",
        // It plainly asks after a part that could hold a subject, too.
        "You said two loops, do this loop and the next loop share state, what happens on empty input?",
    ] {
        assert_eq!(count_asks(question), 2, "{question}");
    }
    // An acknowledgment before the ask does not hide it.
    assert_eq!(
        count_asks("Thanks, what's the edge case, and what's the complexity?"),
        2
    );
    // "When" opens a question as well as a condition.
    assert_eq!(
        count_asks("When does the loop stop, and what does it return?"),
        2
    );
}

#[test]
fn a_question_after_a_part_that_asks_nothing_is_counted() {
    assert_eq!(
        count_asks(
            "Before we wrap up, could you explain the complexity? Also, are there any edge cases you've considered?"
        ),
        2
    );
    assert_eq!(
        count_asks("To confirm, what is the total number of operations?"),
        1
    );
    assert_eq!(
        count_asks("For that example, where the target is 0, what amount would its partner need?"),
        1
    );
    assert_eq!(
        count_asks(
            "Before we move on, what is the time complexity, and what is the space complexity?"
        ),
        2
    );
    // Without a question mark the order stays, and nothing is asked.
    assert_eq!(
        count_asks("Before we dive into the code, let's make sure we're on the same page."),
        0
    );

    // In a question too, a part that a question word opens straight before a
    // subject or a noun phrase is a statement, so the ask after it leads.
    for question in [
        "What you have works, but how would you handle duplicates?",
        "What you wrote is correct, but is it optimal?",
        "How you handled the empty case is clear, but what happens with one item?",
    ] {
        assert_eq!(count_asks(question), 1, "{question}");
    }

    // "Why" before a noun phrase asks with its verb left out, so a question
    // after it is a second ask; before a pronoun it still opens a statement.
    for question in [
        "Why this approach, what are the trade-offs?",
        "Why a hash map, what would an array cost?",
        "Why the early return, what happens if you remove it?",
        "Why this order, would another order work?",
        "If the input is malformed, why the extra allocation, what would you return?",
        // The cost: a "why" clause with a determiner as a subject.
        "Why this is slow is clear, but what would you change?",
    ] {
        assert_eq!(count_asks(question), 2, "{question}");
    }
    assert_eq!(
        count_asks("Why it works is clear, but what would you change?"),
        1
    );

    // "But" leads a question in as "so" does.
    assert_eq!(
        count_asks("That works, but how would you handle duplicates?"),
        1
    );
    assert_eq!(
        count_asks(
            "That handles the first example, but what happens when the list is empty? Also, what is the time complexity?"
        ),
        2
    );

    // After a plain statement a "but" part has nothing to go on, so it is the
    // question, as after "so", unless a tag follows it.
    for question in [
        "That works, but is the input sorted?",
        "That works, but does the loop stop?",
        // A "where" part after it that only describes is no later ask.
        "That works, but is the input sorted, where the test fails?",
    ] {
        assert_eq!(count_asks(question), 1, "{question}");
    }

    // After a condition, even one behind an opening, such a part goes on it
    // with nothing asked after it, and the condition alone asks nothing.
    for question in [
        "If the list is sorted, but has duplicates?",
        "Before we wrap up, if the list is empty, but has duplicates?",
    ] {
        assert_eq!(count_asks(question), 0, "{question}");
    }

    // In a question a statement with a subject of its own closes the condition,
    // so a "but" part after it is the question, as after "so". Without a
    // question mark the condition holds the part still, and an aside in the
    // condition does not close it.
    for question in [
        "If the list is empty, it returns zero, but does the loop stop?",
        "If the list is empty, it returns zero, so does the loop stop?",
    ] {
        assert_eq!(count_asks(question), 1, "{question}");
    }
    for question in [
        // Before a tag a part that does not plainly ask stays behind.
        "Your loop is fast, but has a bug, right?",
        "If the list is empty, it returns zero, but has a bug, right?",
        "If the list is empty, it returns zero, but is still slow.",
        "If the input, which is sorted, holds one item, but has duplicates?",
        // A part that "and" or "or" joins on adds to the condition.
        "If the list is empty, or it has one item, but is still sorted?",
        // The cost: without a comma the statement is part of the condition.
        "If the list is empty it returns zero, but does the loop stop?",
    ] {
        assert_eq!(count_asks(question), 0, "{question}");
    }
    // The cost: an aside with a subject of its own closes the condition too.
    assert_eq!(
        count_asks("If the list, the one you sorted, is empty, but has duplicates?"),
        1
    );
    assert_eq!(
        count_asks(
            "If the list is empty, it returns zero, but does the loop stop? Also, what is the time complexity?"
        ),
        2
    );
    assert_eq!(
        count_asks("That works, but does the loop stop? Also, what is the time complexity?"),
        2
    );

    // A "but" part that opens with an auxiliary but does not plainly ask goes
    // on the predicate before it; one with a subject or a question word, and a
    // part without "but", is a second ask.
    for question in [
        "How does your solution handle an input that is sorted, but has duplicates?",
        "What happens if the array is sorted, but has duplicates?",
        "What happens if the worker retries, but does the same work twice?",
        "What happens if the cache misses, but does the lookup again?",
        // The cost: a "does" question about a noun phrase reads the same way.
        "What does it return, but does the loop stop?",
        // After a condition such a part stays with the condition.
        "If the list is sorted, but has duplicates, what does it return?",
        "If the worker retries, but does the same work twice, what happens next?",
        "If the cache misses, but does the lookup again, what does it cost?",
        "If the list is empty, but has duplicates, and what does it return?",
        // A condition after an opening counts, and so does a later ask that
        // "and" joins on.
        "Before we wrap up, if the list is empty, but has duplicates, and what does it return?",
        "The list is sorted, but has duplicates, and how would you skip them?",
        // The cost: a "but" question about a noun phrase stays with it too.
        "If the list is empty, but is the input sorted, what does it return?",
        // "Do" before "it", "this" or "that" is an instruction's verb, so the
        // part goes on the ask before it, after "but" or "and".
        "Could you explain the invariant, but do it with a concrete example?",
        "Could you walk me through it, but do it step by step?",
        "What would you change, but do that without extra memory?",
        "How would you test it, but do this in place?",
        // After "and" or "but" the part's place makes "do this" or "do that" an
        // instruction whatever follows, a compound object too, and, the cost, a
        // compound-subject question.
        "Could you sort it, and do that for the left half and the right half?",
        "Could you sort it, and do this and explain why?",
        "Could you cache it, and do that so it's faster?",
        "Could you explain the loop, and do this problem in one pass?",
        "Could you test it, and do that and the empty case too?",
        "Could you fix the loop, and do this and the edge cases before we run it?",
        "What does it return, but do this function and its helper share state?",
        "Before we wrap up, could you explain the invariant, and do it in one pass?",
    ] {
        assert_eq!(count_asks(question), 1, "{question}");
    }

    // Only after a part that asks: where nothing before it asks, the words
    // after the object decide, as for "do this" that opens the sentence.
    for question in [
        "And do this loop and the next loop share state?",
        "That works, but do this loop and recursion use the same memory?",
        "I ran it, and do that and the empty case finish?",
    ] {
        assert_eq!(count_asks(question), 1, "{question}");
    }
    assert_eq!(
        count_asks("And do this loop and the next loop share state? What about time?"),
        2
    );

    // The costs: an instruction before it asks nothing, and a question in an
    // earlier sentence is not read.
    assert_eq!(
        count_asks("Do it in one pass, and do this and the edge cases too?"),
        1
    );
    assert_eq!(
        count_asks("Could you test it? And do that and the empty case too?"),
        2
    );

    // Any earlier part of the sentence that asks makes it an instruction, not
    // only the part right before it.
    assert_eq!(
        count_asks("What does it cost, and if it is slow, but do that and the empty case too?"),
        1
    );

    // An instruction joined on later asks nothing, so it does not keep a "but"
    // part going on: "but has a bug" is still read as the question.
    assert_eq!(
        count_asks(
            "Could you test it? It works, but has a bug, and do that and the empty case too?"
        ),
        2
    );
    for question in [
        "What does it return, but does it handle duplicates?",
        "What does it return, but could the loop overflow?",
        "If the list is empty, but could the loop overflow, what does it return?",
        "What does it return, but how does it handle duplicates?",
        "What does it return, but do you handle duplicates?",
        "Could you explain the invariant, and do you sort it first?",
        // A "but" part that opens with an ask phrase or a question word, not an
        // auxiliary, asks, whether or not it plainly asks.
        "Could you explain the loop, but tell me about the bound?",
        "Could you explain the loop, but why the extra pass?",
        "What is the cost, does sorting help?",
    ] {
        assert_eq!(count_asks(question), 2, "{question}");
    }
    // An ask phrased as a statement is still not counted.
    assert_eq!(
        count_asks(
            "Before we proceed, could you restate the inputs? Also, I'd love to hear your thoughts on the complexity."
        ),
        1
    );
}

#[test]
fn a_colon_or_a_dash_sets_a_question_apart() {
    assert_eq!(
        count_asks(
            "I can't name it, but I can ask: what kind of structure checks membership quickly?"
        ),
        1
    );
    assert_eq!(
        count_asks(
            "Let's start with the problem itself\u{2014}what inputs are we given, and what should we return?"
        ),
        2
    );
    // A question after one set apart that way is a second ask.
    assert_eq!(
        count_asks(
            "In the second example \u{2014} where the input is empty \u{2014} your loop exits early, so one question: what does it return? Also, what about one item?"
        ),
        2
    );
    // An en dash is a mark as an em dash is.
    for question in [
        "Before we wrap up \u{2013} could you explain the complexity?",
        "Before we wrap up \u{2014} could you explain the complexity?",
    ] {
        assert_eq!(count_asks(question), 1, "{question}");
    }
    for question in [
        // A colon inside a name is no break.
        "What does `std::is_sorted` return?",
        "In `std::is_sorted`, is the check linear?",
        // Nor is a mark after words that already ask, or after a lead-in.
        "Can you clarify one thing: is the input sorted?",
        // Words that ask before an earlier comma count as well.
        "Can you clarify, for example: is the input sorted?",
        "How would you handle this case, say \u{2014} what if the list is empty?",
        "Could you walk me through it, step by step, in order: what happens first?",
        // Also when that part opens with words set off by a mark of its own.
        "One last thing: can you clarify, for example: is the input sorted?",
        "Before we wrap up \u{2014} can you clarify, for example: is the input sorted?",
        "One more question: could you walk me through it, step by step, in order: what happens first?",
        // A "where" part after other words only describes them, so a mark after
        // it still sets the question apart.
        "In the second example \u{2014} where the input is empty \u{2014} your loop exits early, so one question: what does it return?",
        "On the last test \u{2014} where the list has one item \u{2014} the loop never runs, so to be clear: what does it return?",
        "In the second example, where the input is empty, your loop exits early, so one question: what does it return?",
        // One that opens the sentence, after any lead-in, is its ask.
        "Where the input is empty, for example: what does it return?",
        "Okay, where the input is empty, for example: what does it return?",
        "Where the input is empty: what does it return?",
        // Also when a mark, not a comma, follows the statement after it, and
        // when the aside opens a comma part of its own.
        "On the last test \u{2014} where the list has one item \u{2014} the loop never runs \u{2014} so to be clear: what does it return?",
        "In the second example \u{2014} where the input is empty \u{2014} your loop exits early: so one question: what does it return?",
        "In the second example, where the input is empty \u{2014} your loop exits early \u{2014} so one question: what does it return?",
        // The cost: a question set off after one that asks runs on with it.
        "What does it return, and one more thing: is it sorted?",
        "How would you handle this case: what if the list is empty?",
        "How does the inner loop \u{2014} which runs for each element \u{2014} affect the running time?",
        "What does your function \u{2014} when the list is empty \u{2014} return?",
        "Okay: what is the bound?",
    ] {
        assert_eq!(count_asks(question), 1, "{question}");
    }
}

#[test]
fn an_aside_that_states_stays_behind_the_question() {
    for question in [
        "You used a hash map, which gives constant lookups, so what does it cost in memory?",
        "You sorted the array, which is O(n log n), so what is the total cost?",
        "You used recursion, which can overflow the stack, so how deep can it go?",
        "The array, which has n elements, is sorted, so what is the cost?",
        "You used a hash map, which is fast, so what does it cost in memory?",
        "The inner loop, which runs for each element, is O(n), so how does that scale?",
        "Your helper, which would skip duplicates, runs last, so what does it return?",
        "That's the invariant, what we call the loop condition, so how would you prove it?",
        "The array, once sorted, has duplicates adjacent, so how would you skip them?",
        "It, once sorted, has duplicates adjacent, so how would you skip them?",
        "To confirm, which approach is faster?",
        "To confirm, which index is returned, where the input is [3, 3]?",
        "In that example, where the target is 0, the loop exits, right? What does it return?",
        "If you use a hash map, which gives constant lookups, what does it cost in memory?",
        "The sort, once it runs, is the bottleneck, so how would you speed it up?",
        "If the list is empty, the sort, once it runs, is the bottleneck, so how would you speed it up?",
        // A subject need not open with a determiner or a pronoun.
        "Binary search, as you said, is O(log n), so what is the total cost?",
        "Recursion, as written, has no base case, so what happens on an empty list?",
        "Quicksort, in the worst case, is quadratic, so how would you avoid that?",
        "Memoization, as you noted, does the heavy lifting, so what does it cost in memory?",
        "Each pass, after the sort, is linear, so what is the total?",
        "Sorting the array, say, is O(n log n), so what is the total cost?",
        // One with a determiner or a pronoun holds it even straight before, and
        // even with an opening after it.
        "The array is sorted, has no duplicates, so what does it return?",
        "It is sorted, has no duplicates, so what does it return?",
        "The array, before we sort it, has duplicates, so what does it return?",
        "It, before the sort, has duplicates adjacent, so how would you skip them?",
        // So does a bare one whose own part has an auxiliary, and one that an
        // aside, a condition among them, sets off from its verb.
        "Quicksort is in place, has no extra memory, so what is the total cost?",
        "Hashing is fast, has constant lookups, so what does it cost in memory?",
        "Recursion is elegant, is easy to read, so what happens on an empty list?",
        "Binary search, once it runs, is O(log n), so what is the total cost?",
        "One pass, as you said, is linear, so what is the total cost?",
        "First element, as you said, is the pivot, so what happens next?",
        "Quick sort, as you said, is O(n log n), so what is the total cost?",
        "One pass, in the worst case, is linear, so what is the total cost?",
        // The cost: after another bare word, a condition reads as an aside.
        "Excellent, if the list is empty, is the input sorted, what does it return?",
        // "Do", "does" or "did" before a noun phrase is mostly a verb.
        "The second loop, after the sort, does the real work, so what is its cost?",
        "Your code, in the inner loop, did the swap, so what happens next?",
        "The helper, once called, does the merging, so what is left?",
        // After "which", "does" or "did" before a noun phrase is its verb.
        "The helper, which does the merging, runs last, so what is left?",
        "Your code, which did the swap in place, looks right, so what happens next?",
        "The second loop, which does the real work, is quadratic, so what is its cost?",
        // The cost: a bare "which" question about a noun phrase stays behind.
        "Before we wrap up, which does the loop miss, what does it return?",
        // A known miss: a "which" question with no inverted auxiliary reads as
        // "which gives constant lookups" does.
        "If n is zero, which branch runs, what does it return?",
        // The cost: so does one whose "do it" is no inversion.
        "Before we wrap up, which approach would do it best, what does it cost?",
    ] {
        assert_eq!(count_asks(question), 1, "{question}");
    }

    // A part that plainly asks still leads, so the question after it is a
    // second one. So does a part before an ask that "and" joins on.
    for question in [
        "If it is empty, could you explain what happens, what about one item?",
        "Before we wrap up, explain the complexity, what about edge cases?",
        "Before we wrap up, tell me the time complexity, what is the space complexity?",
        "Before we wrap up, talk me through the base case, what does it return?",
        "Before we wrap up, how does the loop stop, what does it return?",
        "Before we wrap up, when does the loop stop, what does it return?",
        // So does a part that opens with an auxiliary when no part before it
        // could hold its subject.
        "Before we wrap up, does the loop stop, what does it return?",
        "If the list is empty, say, is the input sorted, where is it allocated?",
        "Before we wrap up, if the list is empty, is the input sorted, what does it return?",
        "To confirm, if the list is empty, is the input sorted, what does it return?",
        // A part that opens like an ask holds no subject either.
        "If it fails, which happens rarely, in practice, is the result null, what happens next?",
        // An opener straight before the part is no subject.
        "Honestly, is the input sorted, what does it return?",
        "Going back to your helper, does the loop stop, what does it return?",
        // Nor is one that an opening follows, or, after an opening of its own,
        // a condition or another opener.
        "Excellent, before we wrap up, is the input sorted, what does it return?",
        "Interesting, before we move on, does the loop stop, what does it return?",
        "Excellent, to confirm, is the input sorted, what does it return?",
        "Final question, if the list is empty, is the input sorted, what does it return?",
        "One last thing, if the list is empty, say, is the input sorted, what does it return?",
        "One last thing, honestly, is the input sorted, what does it return?",
        "Final question, when it fails, is the result null, what happens next?",
        // A part with nothing but a lead-in is no aside, and a word that opens
        // no noun phrase never holds a subject.
        "Excellent, so, is the input sorted, what does it return?",
        "As you said, if the list is empty, is the input sorted, what does it return?",
        // An opening of one word, or one whose last word names it, holds none
        // even with an aside after it.
        "One more thing, in the worst case, is the loop quadratic, how would you fix it?",
        "One last thing, for an empty list, is the result null, what happens next?",
        "Last question, in your solution, does the loop stop, what does it return?",
        "Quick question, for the empty input, does the function return zero, what about one item?",
        "First, in the worst case, is the loop quadratic, how would you fix it?",
        "Last, in the worst case, is the loop quadratic, how would you fix it?",
        "One more thing, as you said, is the loop quadratic, how would you fix it?",
        "One more point, in your solution, does the loop stop, what does it return?",
        "Quick note, as you said, is the loop quadratic, how would you fix it?",
        "First off, in the worst case, is the loop quadratic, how would you fix it?",
        "Quick follow-up, for an empty list, is the result null, what happens next?",
        "Excellent, one last thing, say, is the input sorted, what does it return?",
        "Before we wrap up, could you explain the complexity, what about edge cases?",
        "Before we wrap up, could the algorithm handle duplicates, what about edge cases?",
        "Before we wrap up, does it stop, what does it return?",
        "Before we wrap up, how much memory does the map use, what about time?",
        "To confirm, where in memory is it stored, what about the stack?",
        "Before we wrap up, which approach is faster, and why would you pick it?",
        "Before we wrap up, which approach would you pick, what are the trade-offs?",
        "Before we wrap up, which data structure would you use, how would you test it?",
        "Before we wrap up, which case does the loop miss, what does it return?",
        "If it fails, who retries, what happens next?",
        "If it is empty, is that a problem, what does it return?",
        // After nothing but a condition, a part that opens with an auxiliary
        // asks, since no subject came before it.
        "If the list is empty, is the input sorted, what does it return?",
        "Okay, if the list is empty, is the input sorted, what does it return?",
        "If the list is empty, does the loop stop, what does it return?",
        "When it fails, is the result null, who retries?",
        // "This" or "that" after "does" is a subject, as after any auxiliary.
        "If the list is empty, does this stop, what does it return?",
        "If the input is empty, does that break it, what would you return?",
        "Before we wrap up, does that make sense, what would you change?",
        "Before we wrap up, is that a problem, what does it return?",
        "The loop runs twice, is that a problem, what does it return?",
        // The cost: a statement whose "does" takes a bare "this".
        "The helper, once called, does this work, so what is left?",
        // The cost: a "who" part that describes leads as well.
        "Suppose a user, who has two sessions open, logs out, what happens?",
        // The cost: a clause whose verb is no auxiliary does not hold it.
        "Quicksort runs in place, has no extra memory, so what is the total cost?",
        // The cost: a subject headed by a word that names a remark reads as an
        // opening.
        "One detail, as you said, is the base case, so what happens on an empty list?",
        "First item, as you said, is the pivot, so what happens next?",
        // The cost: an ask that "and" joins on holds no part back, so an aside
        // with only such an ask after it leads.
        "You used a hash map, which gives constant lookups, and how much memory does it use?",
    ] {
        assert_eq!(count_asks(question), 2, "{question}");
    }

    // Any word that names a remark marks an opening, so the question after the
    // aside is the first of two.
    for opening in [
        "Quick check",
        "Last one",
        "One more detail",
        "Final thought",
        "One last check",
        "Quick clarification",
        "One final remark",
        "Quick aside",
        "First things first",
        "One more item",
        "Quick comment",
        "One last word",
        "One more request",
        "Quick nitpick",
    ] {
        let question =
            format!("{opening}, in your solution, is the output sorted, what does it return?");
        assert_eq!(count_asks(&question), 2, "{question}");
    }
}

#[test]
fn a_description_after_a_question_is_no_second_ask() {
    // "Which", "whose" or "when" that goes on as a statement describes what the
    // question is about, as a "where" part does.
    for question in [
        "Great, so before we wrap up, could you explain the time complexity of your solution, which uses two pointers?",
        "Looking at your solution, can you explain the loop, which handles duplicates?",
        "To confirm, what does it return, when the list is empty?",
        "Could you explain the algorithm, which uses a hash map?",
        // A pronoun, "this" or "that" after a verb is its object.
        "Could you explain the loop, which handles that case?",
        // Straight after "which", "does" before a noun phrase is its verb.
        "Could you explain the helper, which does the merging?",
        // "Do" before "it" or "this" is an instruction, not an inversion.
        "Could you explain the helper, which can do it in one pass?",
        "Could you explain the helper, which can do this in place?",
        // "Which" asks only by putting an auxiliary before its subject.
        "Could you explain the loop, which is quadratic?",
        // After "where" only a pronoun inverts, so a noun subject comes first.
        "Could you explain this case, where both branches do the same work?",
        // The cost: a "which" question with no auxiliary before a subject reads
        // as one too, and so do a "where" question about a noun phrase and a
        // bare "which" one.
        "What is the time complexity, which part dominates?",
        "What does it return, which is faster?",
        "What does it return, where in memory does the loop keep it?",
        "What does it return, which does the loop miss?",
    ] {
        assert_eq!(count_asks(question), 1, "{question}");
    }

    // An auxiliary inverted with its subject, a pronoun or a noun phrase, makes
    // it a question, as an auxiliary straight after "where" or "when" does, and
    // "who" always does.
    for question in [
        "Before we wrap up, how would you test it, which inputs would you pick?",
        "What does it return, which case does the loop miss?",
        "How would you test it, which inputs does the function reject?",
        "What does it return, which inputs do this function's callers pass?",
        "What does it return, which index would the caller see?",
        "What does it return, which does it skip?",
        "How much memory do you allocate, when exactly does the allocator release it?",
        "What does it return, when does it stop?",
        "What does it return, where are duplicates kept?",
        "What does it return, when are duplicates removed?",
        "What does it return, who calls it?",
    ] {
        assert_eq!(count_asks(question), 2, "{question}");
    }
}

#[test]
fn an_offer_stays_one_ask_after_a_part_that_asks_nothing() {
    assert_eq!(
        count_asks(
            "Are there any other edge cases to consider, or are you comfortable with this implementation?"
        ),
        1
    );
    assert_eq!(
        count_asks(
            "Since you've met the constraints, do you think there are other edge cases, or are you comfortable with this implementation?"
        ),
        1
    );

    // The offer comes from the ask: a preference in an opening said before it
    // offers nothing, and one in the ask still does behind an opening.
    for question in [
        "Since you would rather use a map, can you bound the memory, or does the implementation leak entries?",
        "Since you prefer a map, could you bound the memory, or does it leak entries?",
        "Because you want speed, can you bound the memory, or does the implementation leak entries?",
    ] {
        assert_eq!(count_asks(question), 2, "{question}");
    }
    for question in [
        "Before we move on, would you like to run it, or are you ready to test?",
        "Since you are done, would you rather run it, or are you ready to move on?",
        // A known miss: a condition is part of the ask, so a preference in it
        // still offers.
        "If you would rather use a map, can you bound the memory, or does the implementation leak entries?",
    ] {
        assert_eq!(count_asks(question), 1, "{question}");
    }

    // A question word rules the offer out whether or not a part that asks
    // nothing comes first: the leading part does not change the question.
    for question in [
        "How would you handle it, or are you ready to test?",
        "Before we start, how would you handle it, or are you ready to test?",
        "How would you like to handle it, or are you ready to test?",
        "Since you noted that, how would you like to handle it, or are you ready to test?",
    ] {
        assert_eq!(count_asks(question), 2, "{question}");
    }

    // So does a request that asks no yes-or-no question, also when "you" comes
    // in it.
    assert_eq!(
        count_asks("Walk me through what you tried, or are you ready to move on?"),
        2
    );
}

#[test]
fn a_statement_opener_asks_only_in_a_question() {
    assert_eq!(
        count_asks("When you're ready, go ahead. What do you get?"),
        1
    );
    assert_eq!(
        count_asks("Have a look at the second example. What do you get?"),
        1
    );
    assert_eq!(count_asks("When does the loop stop?"), 1);
    assert_eq!(
        count_asks("Do the same for the right half. What does it cost?"),
        1
    );
    assert_eq!(count_asks("Do you see why?"), 1);
}

#[test]
fn a_question_that_opens_with_when_is_not_a_condition() {
    assert_eq!(count_asks("When does it stop, what does it return?"), 2);
    assert_eq!(count_asks("When the list is empty, what do you return?"), 1);

    // A yes-or-no question offered as a choice is one ask; one that is not
    // offered stays two.
    assert_eq!(
        count_asks("Would you sort it first, or does the order not matter?"),
        2
    );
}

#[test]
fn a_statement_a_tag_or_inline_code_adds_no_ask() {
    // Without a question mark, a question word straight before a subject or a
    // noun phrase opens a statement's subject or an object.
    for question in [
        "Walk me through your approach, how it handles duplicates.",
        // Also "why" before a noun phrase, which only a question reads as a
        // question with its verb left out.
        "Walk me through your approach, why the early return matters.",
        "Tell me about the loop, why the early return is there.",
        "Walk me through the loop, why the check comes first.",
        "But why the loop stops early is the key point. What is its complexity?",
        "Tell me about a project you led, what your role was.",
        "But what you have is a good start. What is its complexity?",
        "That's right: and what you have is linear. How would you test it?",
    ] {
        assert_eq!(count_asks(question), 1, "{question}");
    }
    // A question word before its verb still asks.
    assert_eq!(count_asks("What is the complexity, how does it scale."), 2);

    // The cost: "who" asks in any case, also as the object of "walk me
    // through".
    assert_eq!(
        count_asks("Walk me through your approach, who calls it."),
        2
    );

    // A part that describes stays behind a tag, as behind a later question.
    for question in [
        "You used a hash map, which gives constant lookups, right? What does it cost in memory?",
        "Your loop returns early, when the list is empty, right? What about one item?",
        "You used a hash map, which gives constant lookups, correct? What does it cost in memory?",
        "You used a hash map, which gives constant lookups, isn't it? What does it cost in memory?",
        "You used a hash map, which gives constant lookups, don't you think? What does it cost in memory?",
    ] {
        assert_eq!(count_asks(question), 1, "{question}");
    }

    // The cost: a "which" question before a tag reads as a description, also
    // with lead-ins before the tag.
    assert_eq!(count_asks("To confirm, which index is returned, right?"), 0);
    assert_eq!(
        count_asks("To confirm, which index is returned, so right?"),
        0
    );

    // So does any part that does not plainly ask: a statement's own verb, or a
    // "how it ..." object.
    for question in [
        "Your solution, as written, is O(n), right? What does it cost in memory?",
        "Your loop, which is O(n), is the bottleneck, right? How would you speed it up?",
        "So the list is sorted, has no duplicates, right? What does it return?",
        "You mentioned the map, how it stores indices, right? What does it cost?",
    ] {
        assert_eq!(count_asks(question), 1, "{question}");
    }

    // A tag word after other words, or a part of lead-ins alone, is no tag.
    assert_eq!(
        count_asks("To confirm, which index is returned, that is right?"),
        1
    );
    assert_eq!(count_asks("To confirm, which index is returned, so?"), 1);

    // Inline code is not split at its commas, periods or colons.
    for question in [
        "Looking at `helper(nums, is_sorted)`, what does it return?",
        "Looking at `lambda x: is_valid(x)`, what does it return?",
        "Your signature is `merge(left, is_sorted, do_copy)`, right? What does it return?",
        "Looking at `self.helper(nums, is_sorted)`, what does it return?",
        "Looking at `nums.sort()`, what does it cost?",
    ] {
        assert_eq!(count_asks(question), 1, "{question}");
    }
    // The cost: a backtick with no other after it opens no code.
    assert_eq!(
        count_asks("Looking at `helper(nums, is_sorted), what does it return?"),
        2
    );
}
