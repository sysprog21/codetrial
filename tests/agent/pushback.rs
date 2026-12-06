//! How the live prompt tells the interviewer to push back on an answer, and
//! what it may say about hints.

use super::*;

/// Pushback stays generic, a question at a time until the candidate justifies
/// the answer or declines, and a wrong claim is probed with a breaking input,
/// never the problem's limits: the same wording whether or not the problem has
/// probes, none of which reaches the live interviewer.
#[test]
fn pushback_is_generic_and_holds_no_probe() {
    let flat = |text: &str| text.split_whitespace().collect::<Vec<_>>().join(" ");
    for id in ["two-sum", "3sum"] {
        let problem = get_problem(Some(id));
        let prompt = flat(&instructions(problem, 45));
        for rule in [
            "one narrower question per turn about their own answer: why it is correct, what it costs, or which input they would test it on",
            "Ask again only while each reply gives you something new to probe; when they cannot answer, decline or ask to move on, move on.",
            "Supply an input yourself only to challenge an error they stated.",
            "In the behavioral round its one follow-up rule holds instead.",
            "a wrong index or output with one small input that breaks it, a wrong complexity by how the work grows as the input doubles, with no concrete input size of your own. Give the problem's input limits only if they ask.",
        ] {
            assert!(prompt.contains(rule), "{id} lost: {rule}");
        }
        assert!(!prompt.contains("push back once"), "{id}");
    }
    let prompt = flat(&instructions(get_problem(Some("two-sum")), 45));
    for criterion in [
        "kept from pairing with itself",
        "add up to the disputed total and return their positions",
        "States the running time of the approach and which step sets it",
    ] {
        assert!(
            !prompt.contains(criterion),
            "a probe reached the live prompt: {criterion}"
        );
    }
}

/// A played run had the interviewer refuse a rung by inventing a limit ("I can
/// only provide one hint"): the ladder's answer decides, and no limit is told.
#[test]
fn hints_carry_no_invented_limit() {
    let flat = |text: &str| text.split_whitespace().collect::<Vec<_>>().join(" ");
    let prompt = flat(&instructions(get_problem(Some("two-sum")), 45));
    assert!(
        prompt.contains("Never state or invent a hint limit or how many hints are left; `log_hint`'s answer decides each one."),
        "{prompt}"
    );
}

/// A played run had the interviewer, against a candidate who kept a nested
/// loop, explain the two-pointer move and ask for a hash map, none of it
/// through `log_hint`, and pose 100,000 poles as a hypothetical. A candidate
/// who keeps a slower approach keeps it, and a complexity probe supplies no
/// input size.
#[test]
fn a_kept_slower_approach_is_not_answered_with_a_faster_one() {
    let flat = |text: &str| text.split_whitespace().collect::<Vec<_>>().join(" ");
    let prompt = flat(&instructions(
        get_problem(Some("container-with-most-water")),
        45,
    ));
    for rule in [
        "If they keep a slower approach after your question, acknowledge the cost they identified and let them continue with it; at Optimizations, ask what improvements they see.",
        "Never name, explain or propose a faster technique yourself, or ask for one by name; only a `log_hint` clue carries one.",
        "with no concrete input size of your own. Give the problem's input limits only if they ask.",
    ] {
        assert!(prompt.contains(rule), "lost: {rule}");
    }
}

/// Played runs had the interviewer cite the input limits unasked in four
/// runs, whatever the prompt said, because the figures sat in it, in the
/// constraint line and in clarification answers ("Between 2 and 10^4."). The
/// bank now marks the clarifications that state a limit: each is listed in the
/// live prompt as a Lookup and served whole by `read_constraints`, and every
/// other one is answered in the prompt and not served. No constraint figure
/// is in the prompt unless the problem's own contract writes it.
/// Problems whose contract text itself writes a figure from their constraints.
/// The contract is shown to the candidate, so the figure stays in the prompt;
/// moving it into the constraints takes a problem off this list.
const CONTRACT_WRITES_A_LIMIT: &[&str] = &[
    "average-of-levels-in-binary-tree",
    "binary-search-tree-iterator",
    "binary-tree-level-order-traversal",
    "binary-tree-maximum-path-sum",
    "binary-tree-right-side-view",
    "binary-tree-zigzag-level-order-traversal",
    "bitwise-and-of-numbers-range",
    "clone-graph",
    "construct-binary-tree-from-inorder-and-postorder-traversal",
    "construct-binary-tree-from-preorder-and-inorder-traversal",
    "construct-quad-tree",
    "count-complete-tree-nodes",
    "flatten-binary-tree-to-linked-list",
    "happy-number",
    "integer-to-roman",
    "invert-binary-tree",
    "kth-smallest-element-in-a-bst",
    "lowest-common-ancestor-of-a-binary-tree",
    "lru-cache",
    "maximum-depth-of-binary-tree",
    "minimum-absolute-difference-in-bst",
    "number-of-1-bits",
    "number-of-islands",
    "partition-list",
    "populating-next-right-pointers-in-each-node-ii",
    "powx-n",
    "remove-duplicates-from-sorted-list-ii",
    "remove-nth-node-from-end-of-list",
    "reverse-bits",
    "reverse-nodes-in-k-group",
    "roman-to-integer",
    "rotate-list",
    "same-tree",
    "snakes-and-ladders",
    "sqrtx",
    "sum-root-to-leaf-numbers",
    "surrounded-regions",
    "symmetric-tree",
    "validate-binary-search-tree",
];

#[test]
fn the_live_prompt_holds_no_limit_figure_and_the_tool_serves_them() {
    let flat = |text: &str| text.split_whitespace().collect::<Vec<_>>().join(" ");

    // Every figure a constraint states: an exponent, or a number of two digits
    // or more.
    let figures = |text: &'static str| {
        text.split(|c: char| c.is_whitespace() || c == ',' || c == ';')
            .map(|word| word.trim_matches(|c: char| !c.is_ascii_alphanumeric() && c != '^'))
            .filter(|word| {
                word.contains('^') || (word.len() >= 2 && word.chars().all(|c| c.is_ascii_digit()))
            })
    };
    let call = codetrial::gemini::GeminiFunctionCall {
        id: "limits".to_string(),
        name: codetrial::runtime::TOOL_READ_CONSTRAINTS.to_string(),
        args: json!({}),
    };
    let mut in_contract = Vec::new();
    for problem in PROBLEMS {
        let prompt = flat(&instructions(problem, 45));
        let mut state = RuntimeState::for_problem(problem);
        let raw = codetrial::livekit::execute_tool_call(&mut state, &call)["result"]
            .as_str()
            .map(str::to_string)
            .expect("a text answer");
        let served = flat(&raw);
        let variant = problem.variant();
        let mut answer_lines = raw.split('\n');
        assert_eq!(
            answer_lines.next(),
            Some(variant.constraints.join("; ").as_str())
        );
        let limits: Vec<String> = variant
            .limit_clarifications
            .iter()
            .map(|at| {
                let (question, answer) = variant.clarifications[*at];
                format!("Asked: {question} Answer: {answer}")
            })
            .collect();
        assert_eq!(answer_lines.collect::<Vec<_>>(), limits, "{}", problem.id);
        for (at, (question, answer)) in variant.clarifications.iter().enumerate() {
            let (question, answer) = (flat(question), flat(answer));
            let marked = prompt.contains(&format!("Asked: {question} Lookup: `read_constraints`"));
            let served_pair = served.contains(&format!("Asked: {question} Answer: {answer}"));
            let answered = prompt.contains(&format!("Asked: {question} Answer: {answer}"));
            let limit = variant.limit_clarifications.contains(&at);
            assert_eq!(
                (marked, served_pair, answered),
                (limit, limit, !limit),
                "{}: {question}",
                problem.id
            );
        }
        let words = |text: &str| {
            text.split(|c: char| !c.is_ascii_alphanumeric() && c != '^')
                .map(str::to_string)
                .collect::<std::collections::HashSet<_>>()
        };

        // The problem's own section: a small figure such as 12 also appears in
        // the generic rules around it.
        let section = prompt
            .split_once("THE EXERCISE")
            .and_then(|(_, rest)| rest.split_once("SOURCE DISCIPLINE"))
            .map(|(section, _)| section)
            .expect("the exercise section");

        // The contract, the brief and the worked examples are allowed: the
        // first is the bank's (counted below), the others are on screen.
        let shown = std::iter::once(variant.contract)
            .chain(variant.brief.iter().copied())
            .chain(
                variant
                    .examples
                    .iter()
                    .flat_map(|(input, output, why)| [*input, *output, why.unwrap_or_default()]),
            )
            .collect::<Vec<_>>()
            .join(" ");
        let (held, written, shown) = (words(section), words(variant.contract), words(&shown));
        for figure in variant.constraints.iter().copied().flat_map(figures) {
            if written.contains(figure) {
                in_contract.push(problem.id);
            } else if !shown.contains(figure) {
                assert!(
                    !held.contains(figure),
                    "{}: the prompt holds {figure}",
                    problem.id
                );
            }
        }
    }
    in_contract.sort_unstable();
    in_contract.dedup();
    assert_eq!(
        in_contract, CONTRACT_WRITES_A_LIMIT,
        "a problem whose contract text writes a limit figure joined or left the list"
    );

    // Limits in plain figures go too, from the clarifications and the rubric,
    // and a policy that only looks like one stays answered.
    for (id, gone, kept) in [
        ("game-of-life", "From 1 to 25 rows", None),
        ("climbing-stairs", "n is between 1 and 45", None),
        ("evaluate-division", "Between 1 and 20 relationships", None),
        ("integer-to-roman", "", Some("I is 1, V is 5")),
        ("construct-quad-tree", "n <= 64", None),
        (
            "substring-with-concatenation-of-all-words",
            "",
            Some("Any character position"),
        ),
    ] {
        let prompt = flat(&instructions(get_problem(Some(id)), 45));
        assert!(
            gone.is_empty() || !prompt.contains(gone),
            "{id} holds {gone}"
        );
        assert!(
            kept.is_none_or(|kept| prompt.contains(kept)),
            "{id} lost {kept:?}"
        );
    }
}

/// A played run had the interviewer look the limits up to check a candidate's
/// assumption, then recite them unasked and cite them again in a pushback.
/// A lookup made to judge a claim stays silent: a figure is said only when
/// the candidate asked for that limit.
#[test]
fn a_lookup_to_check_a_claim_stays_silent() {
    let flat = |text: &str| text.split_whitespace().collect::<Vec<_>>().join(" ");
    let prompt = flat(&instructions(get_problem(Some("two-sum")), 45));
    assert!(
        prompt.contains(
            "A lookup to check a claim is silent: judge with it, and say a figure only when they asked for that limit."
        ),
        "{prompt}"
    );
    // The tool's own description says the same, so the two cannot disagree.
    let tools = codetrial::gemini::live_tool_declarations(
        InterviewLoop::CodingBehavioral,
        InterviewMode::Coding,
        false,
    );
    let described = tools
        .as_array()
        .and_then(|tools| tools.iter().find(|tool| tool["name"] == "read_constraints"))
        .and_then(|tool| tool["description"].as_str())
        .unwrap_or_default();
    assert!(
        described.contains("a lookup made to check a claim adds no figure they did not ask for"),
        "{described}"
    );
}

/// Every plan Jim can be given, and every prompt a recovery sends, keeps the
/// default plan's discipline: no probe criterion, and no constraint figure the
/// default instructions do not already carry (the contract's own, or a figure
/// on screen, which the test above allows there). A mode or loop that wrote a
/// figure or a probe of its own would leak it only in that plan.
#[test]
fn every_plan_and_recovery_keeps_probes_and_limits_out() {
    let flat = |text: &str| text.split_whitespace().collect::<Vec<_>>().join(" ");
    let words = |text: &str| {
        text.split(|c: char| !c.is_ascii_alphanumeric() && c != '^')
            .map(str::to_string)
            .collect::<std::collections::HashSet<_>>()
    };
    let figures = |text: &'static str| {
        text.split(|c: char| c.is_whitespace() || c == ',' || c == ';')
            .map(|word| word.trim_matches(|c: char| !c.is_ascii_alphanumeric() && c != '^'))
            .filter(|word| {
                word.contains('^') || (word.len() >= 2 && word.chars().all(|c| c.is_ascii_digit()))
            })
            .collect::<Vec<_>>()
    };
    let bank: Value =
        serde_json::from_str(include_str!("../../problem-bank/variants.json")).unwrap();
    let (mut plans, mut probed) = (0, 0);
    for problem in PROBLEMS {
        let default = words(&instructions(problem, 45));
        let criteria = bank[problem.id]["probes"]
            .as_array()
            .map(|probes| {
                probes
                    .iter()
                    .map(|probe| flat(probe["criterion"].as_str().unwrap()))
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default();
        probed += usize::from(!criteria.is_empty());
        let limits = problem
            .variant()
            .constraints
            .iter()
            .copied()
            .flat_map(figures)
            .filter(|figure| !default.contains(*figure))
            .collect::<Vec<_>>();
        let state = RuntimeState::for_problem(problem);
        let mut texts = vec![
            ("cold restart", codetrial::agent::cold_restart(&state)),
            (
                "compressed context",
                codetrial::agent::compressed_context(&state),
            ),
            (
                "resumed context",
                codetrial::agent::resumed_context(&state, true, None),
            ),
        ];
        for mode in [InterviewMode::Coding, InterviewMode::Whiteboard] {
            for interview_loop in [InterviewLoop::CodingOnly, InterviewLoop::CodingBehavioral] {
                let options = codetrial::runtime::RuntimeOptions {
                    voice: None,
                    accent: None,
                    example_drawing_enabled: false,
                    candidate_led_enabled: false,
                    profile: InterviewProfile::default(),
                    grounding: InterviewGrounding::default(),
                    interview_loop,
                    examples_hidden: false,
                    interview_mode: mode,
                    code_execution_disabled: false,
                };
                texts.push(("a plan", build_instructions_for_plan(problem, 45, &options)));
            }
        }
        for (surface, text) in texts {
            plans += 1;
            let (text, held) = (flat(&text), words(&text));
            for criterion in &criteria {
                assert!(
                    !text.contains(criterion.as_str()),
                    "{}: a probe reached the {surface}: {criterion}",
                    problem.id
                );
            }
            for figure in &limits {
                assert!(
                    !held.contains(*figure),
                    "{}: the {surface} holds {figure}",
                    problem.id
                );
            }
        }
    }
    assert_eq!(plans, PROBLEMS.len() * 7);
    assert!(probed >= 6, "the probe problems were read: {probed}");
}
