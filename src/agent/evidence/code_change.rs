//! What one edit did to the program: the facts a walk of each syntax tree
//! collects, and the class the difference between two of them falls in.

use super::CodeChangeClass;
use super::node_kinds::{
    CLOSURE_PREFIX, closure_kind, comment_kind, control_kind, data_structure_kind,
    function_scope_kind, interface_kind, loop_kind, unnest,
};

/// How many changed node kinds one edit may record. A paste over the template
/// changes dozens of kinds at once, and the list is kept twice, in
/// `code.last_analysis` and in the entry. No prompt carries it; the ledger and
/// its replay do.
const MAX_CHANGED_NODE_FACTS: usize = 12;

/// How the program `before` became the program `after`, two parsed buffers of
/// one language, and the node kinds whose count moved.
pub(super) fn classify_change(
    before: (tree_sitter::Node<'_>, &str),
    after: (tree_sitter::Node<'_>, &str),
    grammar: &str,
) -> (CodeChangeClass, Vec<String>) {
    let before = syntax_facts(before.0, before.1, grammar);
    let after = syntax_facts(after.0, after.1, grammar);
    let changed_nodes = changed_node_facts(&before.node_counts, &after.node_counts);

    // Read once, and read whole. The predicates below disagree on purpose about
    // what a closure's insides mean: a loop written inside a lambda is still a
    // loop the candidate wrote, and a dict built in one is still a dict, but a
    // closure's parameter list is not the enclosing function's signature. So
    // the first two are asked about the kind with its nesting stripped and the
    // last about the kind as recorded. Spelled out here because it used to be
    // an accident -- two predicates matched exactly and one on substrings, so
    // the prefix blinded two of the three and not the third, and nothing said
    // which behaviour was meant.
    let changed_kinds = || {
        changed_nodes
            .iter()
            .map(|fact| fact.split(':').next().unwrap_or_default())
    };
    let classification = if before.node_counts == after.node_counts
        && before.identifiers == after.identifiers
        && before.leaves == after.leaves
        && before.shape == after.shape
    {
        if before.comments != after.comments {
            CodeChangeClass::CommentOnly
        } else {
            CodeChangeClass::FormattingOnly
        }
    } else if before.interface_leaves != after.interface_leaves {
        CodeChangeClass::FunctionInterface
    } else if before.loop_bindings != after.loop_bindings {
        CodeChangeClass::ControlFlow
    } else if before.node_counts == after.node_counts && before.leaves == after.leaves {
        // Same identifiers in a different order is not a rename, it is an
        // argument swap, and calling it `identifier_only` told the report the
        // candidate had renamed something while the call they actually changed
        // went unmentioned. The multiset separates the two.
        //
        // Nor is pointing one reference at another name that already exists.
        // `return x` becoming `return y` changes what the function returns, and
        // read as a rename it never armed a review. A rename maps every
        // occurrence of one name to one new name and no two names to the same
        // one, and each changed reference has to resolve, old name and new, to
        // the same local binding.
        if before.shape == after.shape
            && before.identifiers != after.identifiers
            && sorted(&before.identifiers) != sorted(&after.identifiers)
            && consistent_rename(&before, &after)
        {
            CodeChangeClass::IdentifierOnly
        } else {
            CodeChangeClass::Expression
        }
    } else if before.node_counts == after.node_counts {
        CodeChangeClass::Expression
    } else if changed_kinds().any(|kind| control_kind(unnest(kind))) {
        CodeChangeClass::ControlFlow
    } else if changed_kinds().any(|kind| data_structure_kind(unnest(kind))) {
        CodeChangeClass::DataStructure
    } else if changed_kinds().any(interface_kind) {
        CodeChangeClass::FunctionInterface
    } else {
        // Every kind outside the three categories, however many moved. Adding
        // `- 1` to a loop bound adds an operator and a literal, two kinds, and
        // counting them as a mixed edit described one expression as several.
        CodeChangeClass::Expression
    };

    // Bounded after classifying, never before: the facts are ordered by node
    // kind, so a cap applied first would decide control flow against whatever
    // the alphabet happened to keep.
    (classification, bounded_node_facts(changed_nodes))
}

fn changed_node_facts(
    before: &std::collections::BTreeMap<String, u32>,
    after: &std::collections::BTreeMap<String, u32>,
) -> Vec<String> {
    let kinds = before
        .keys()
        .chain(after.keys())
        .collect::<std::collections::BTreeSet<_>>();
    kinds
        .into_iter()
        .filter_map(|kind| {
            let old = before.get(kind).copied().unwrap_or(0);
            let new = after.get(kind).copied().unwrap_or(0);
            match new.cmp(&old) {
                std::cmp::Ordering::Greater => Some(format!("{kind}:added:{}", new - old)),
                std::cmp::Ordering::Less => Some(format!("{kind}:removed:{}", old - new)),
                std::cmp::Ordering::Equal => None,
            }
        })
        .collect()
}

/// Keeps the count of what was dropped rather than the facts themselves, so a
/// truncated list still says it is one.
fn bounded_node_facts(mut facts: Vec<String>) -> Vec<String> {
    if facts.len() <= MAX_CHANGED_NODE_FACTS {
        return facts;
    }
    let dropped = facts.len() - MAX_CHANGED_NODE_FACTS;
    facts.truncate(MAX_CHANGED_NODE_FACTS);
    facts.push(format!("+{dropped} more"));
    facts
}

/// A spelling substitution needs a binding in the same scope. Otherwise
/// `min(xs)` becoming `max(xs)` would suppress review of a changed computation.
/// Unrecognized bindings and references across scopes stay substantive; this
/// is deliberately not a name resolver for all five languages.
fn consistent_rename(before: &SyntaxFacts<'_>, after: &SyntaxFacts<'_>) -> bool {
    let mut forward = std::collections::HashMap::new();
    let mut backward = std::collections::HashMap::new();
    before.identifiers.len() == after.identifiers.len()
        && before
            .identifiers
            .iter()
            .zip(&after.identifiers)
            .enumerate()
            .all(|(index, (old, new))| {
                *forward.entry(*old).or_insert(*new) == *new
                    && *backward.entry(*new).or_insert(*old) == *old
                    && (old == new || {
                        let old_scope = before.identifier_scopes[index];
                        old_scope == after.identifier_scopes[index]
                            && old_scope.is_some_and(|scope| {
                                let bound = before.resolve(scope, old);
                                bound.is_some() && bound == after.resolve(scope, new)
                            })
                    })
            })
}

impl SyntaxFacts<'_> {
    /// The scope whose binding a reference to `name` in `scope` reads: the
    /// nearest enclosing one that binds it. A reference inside a loop or a
    /// branch reads the function's local, so requiring the binding in the
    /// reference's own scope called every rename of a variable used in a
    /// block a change of program. A Python class body is skipped from the
    /// methods inside it, which cannot see its names.
    ///
    /// A chain of parents visits each scope at most once, so the walk takes no
    /// more steps than there are scopes: a table that ever named a scope its
    /// own ancestor ends in a wrong answer rather than a loop with no end.
    fn resolve(&self, scope: usize, name: &str) -> Option<usize> {
        std::iter::successors(Some(scope), |&current| self.scope_parents[current])
            .take(self.scope_parents.len())
            .find(|&current| {
                (current == scope || !self.class_scopes.contains(&current))
                    && self.local_bindings.contains(&(current, name))
            })
    }
}

fn local_binding(node: tree_sitter::Node<'_>, parent: tree_sitter::Node<'_>) -> bool {
    let field = |name| parent.child_by_field_name(name) == Some(node);
    match parent.kind() {
        "parameters" | "formal_parameters" | "lambda_parameters" => true,
        "assignment" | "for_statement" | "for_in_clause" => field("left"),
        "variable_declarator" | "formal_parameter" | "catch_formal_parameter" => field("name"),
        "init_declarator" | "parameter_declaration" => field("declarator"),
        "default_parameter" | "typed_default_parameter" => field("name"),

        // Python's typed parameter names its identifier with no field.
        "typed_parameter" => parent.named_child(0) == Some(node),
        _ => false,
    }
}

fn local_reference(node: tree_sitter::Node<'_>, parent: tree_sitter::Node<'_>) -> bool {
    // Member names and keyword labels do not refer to a local of that spelling.
    !["attribute", "field", "name", "alias"]
        .into_iter()
        .any(|field| parent.child_by_field_name(field) == Some(node))
        && !matches!(
            parent.kind(),
            "dotted_name" | "global_statement" | "nonlocal_statement" | "method_reference"
        )
}

fn sorted<'a>(identifiers: &[&'a str]) -> Vec<&'a str> {
    let mut sorted = identifiers.to_vec();
    sorted.sort_unstable();
    sorted
}

/// The children of a definition that its own scope holds: the parameters, which
/// C and C++ keep in the declarator, and the body. JavaScript names the lone
/// parameter of an arrow function in the singular.
fn definition_parts(definition: tree_sitter::Node<'_>) -> [Option<usize>; 4] {
    ["parameters", "parameter", "declarator", "body"].map(|field| {
        definition
            .child_by_field_name(field)
            .map(|child| child.id())
    })
}

/// Whether a child of a definition is read in the definition's own scope. The
/// rest of the header is read where the definition stands: a base class, a
/// decorator or annotation, a computed name, a return type, a lambda's
/// captures. A local of the body hides none of what those name.
///
/// Three parts of the scope carry no field: a constructor's initializers, which
/// read its parameters, the body of a function that is one `try`, and the
/// parameter declarations of an old-style C function.
///
/// Defaults and parameter annotations sit inside the parameters, whose
/// references `syntax_facts` leaves unresolved.
fn inside_definition(child: tree_sitter::Node<'_>, parts: &[Option<usize>; 4]) -> bool {
    parts.contains(&Some(child.id()))
        || matches!(
            child.kind(),
            "field_initializer_list" | "try_statement" | "declaration"
        )
}

/// Borrowed from the trees and buffers being compared, which outlive it: the
/// facts are only ever compared with each other inside one analysis and never
/// stored, so hashing each token (and formatting each leaf first) bought
/// nothing but a SHA-256 and an allocation per token per keystroke.
#[derive(Default)]
struct SyntaxFacts<'a> {
    node_counts: std::collections::BTreeMap<String, u32>,
    identifiers: Vec<&'a str>,
    identifier_scopes: Vec<Option<usize>>,
    local_bindings: std::collections::HashSet<(usize, &'a str)>,
    /// Each scope's enclosing scope, by scope number; the root has none.
    scope_parents: Vec<Option<usize>>,
    /// Python class bodies, whose names the methods inside cannot see.
    class_scopes: std::collections::HashSet<usize>,
    /// Kind and text, since `+` and a string holding "+" are different leaves.
    leaves: Vec<(&'a str, &'a str)>,
    comments: Vec<&'a str>,
    /// `None` stands in for a parameter's name, so that gaining or losing a
    /// parameter moves these and renaming one does not. Not a leaf, so it
    /// cannot collide with the leaves it sits beside.
    interface_leaves: Vec<Option<(&'a str, &'a str)>>,
    /// Every named node but a comment, with its depth, in document order.
    /// Python spells a block in whitespace alone, so dedenting a `return` out
    /// of a loop moves no node, no identifier and no token: the counts and the
    /// leaves above are identical, and without the nesting the edit read as a
    /// reindent. A brace language moves a `}` for the same edit; this is the
    /// same fact for the grammar that has none.
    shape: Vec<(&'a str, u32)>,
    /// Each loop's kind followed by the named kinds of what it binds, the
    /// target of a `for ... in`, `for ... of` or `for (... : ...)`. Kinds
    /// alone, so renaming the loop variable is still a rename, while `for i in`
    /// becoming `for i, n in` changes what the loop iterates with: the loop
    /// was already there, so its count never moved, and the new tuple pattern
    /// was all the edit showed.
    ///
    /// Not a C-style loop's initializer, which holds the start value as well
    /// as the variable: `int i = 0` becoming `int i = n - 1` is the same
    /// off-by-one Python spells in `range`, and it read as control flow in C
    /// and JavaScript while Python read it as an expression. C++ puts an
    /// optional init-statement under the same field name ahead of a range
    /// loop's declarator, which it would have shadowed.
    loop_bindings: Vec<&'a str>,
}

/// Walks the tree in document order and records what a change to the code can
/// move: the named structure, the identifiers, and every leaf token.
///
/// Both halves of that are load-bearing. Operators are anonymous tokens in
/// every grammar here, so a walk that keeps only named nodes sees `a + b` and
/// `a - b` as the same program and reports the edit as formatting; they are
/// leaves, so collecting anonymous leaves is what makes an operator visible.
/// Order is the other half: the facts are compared as sequences rather than
/// sets, so swapping two arguments is a change even though the multiset of
/// identifiers is untouched. Document order is what makes that comparison
/// stable across runs, which is why the children go on the stack backwards.
///
/// A closure is walked like anything else, but everything inside one is
/// qualified as a closure's. A comparator passed to a sort is spelled with the
/// same node kinds a function signature is - `formal_parameters` in Java,
/// `parameter_list` in C++ - so counting the two as one kind reported writing a
/// comparator as changing the enclosing function's signature, and, because that
/// branch is taken early, said nothing about the loop the candidate added
/// beside it. The closure's own node keeps its kind, because gaining a lambda
/// is a fact about the code the candidate wrote; only what is nested inside it
/// is qualified.
fn syntax_facts<'a>(
    root: tree_sitter::Node<'a>,
    source: &'a str,
    grammar: &str,
) -> SyntaxFacts<'a> {
    struct Frame<'tree> {
        node: tree_sitter::Node<'tree>,
        in_parameters: bool,
        in_closure: bool,
        /// Parameters here belong to no signature: a closure's or a catch's.
        opaque_parameters: bool,
        in_binding: bool,
        depth: u32,
        scope: usize,
        // Defaults and comprehension iterables can resolve outside this scope.
        ambiguous_references: bool,
    }
    let mut stack = vec![Frame {
        node: root,
        in_parameters: false,
        in_closure: false,
        opaque_parameters: false,
        in_binding: false,
        depth: 0,
        scope: 0,
        ambiguous_references: false,
    }];
    let mut facts = SyntaxFacts {
        scope_parents: vec![None],
        ..SyntaxFacts::default()
    };
    let mut next_scope = 0;

    // `Node::kind` is an FFI call and a UTF-8 validation scan every time, and
    // this loop asked for it seven times a node over a walk that runs twice per
    // analysis.
    let mut scratch = String::new();
    let mut cursor = root.walk();
    while let Some(Frame {
        node,
        in_parameters,
        in_closure,
        opaque_parameters,
        in_binding,
        depth,
        mut scope,
        ambiguous_references,
    }) = stack.pop()
    {
        let kind = node.kind();
        let nested_block = grammar != "python"
            && matches!(kind, "block" | "statement_block" | "compound_statement")
            && node
                .parent()
                .is_some_and(|parent| !function_scope_kind(parent.kind()));
        let scoped_statement = grammar != "python"
            && matches!(
                kind,
                "for_statement"
                    | "for_in_statement"
                    | "for_range_loop"
                    | "enhanced_for_statement"
                    | "catch_clause"
                    | "if_statement"
                    | "switch_statement"
                    | "while_statement"
            );
        let definition =
            function_scope_kind(kind) || matches!(kind, "class_definition" | "class_declaration");
        let outer = scope;
        if nested_block
            || scoped_statement
            || definition
            || matches!(
                kind,
                "list_comprehension"
                    | "set_comprehension"
                    | "dictionary_comprehension"
                    | "generator_expression"
            )
        {
            next_scope += 1;
            facts.scope_parents.push(Some(scope));
            scope = next_scope;
            if grammar == "python" && kind == "class_definition" {
                facts.class_scopes.insert(scope);
            }
        }

        // A Python `\` joins two lines into one, which is layout like the
        // newline it hides, but the grammar makes it a named token: breaking a
        // long expression across lines read as an expression edit and moved the
        // review gate. It is a leaf, so there is nothing beneath to walk.
        if kind == "line_continuation" {
            continue;
        }
        let is_comment = comment_kind(kind);
        if node.is_named() && !is_comment {
            facts.shape.push((kind, depth));
            if in_binding {
                facts.loop_bindings.push(kind);
            }
        }
        let mut binding = None;
        if loop_kind(kind) {
            facts.loop_bindings.push(kind);
            binding = ["left", "declarator", "name"]
                .into_iter()
                .find_map(|field| node.child_by_field_name(field))
                .map(|child| child.id());
        }
        if node.is_named() {
            if is_comment {
                if let Ok(text) = node.utf8_text(source.as_bytes()) {
                    facts.comments.push(text);
                }
            } else {
                // Keyed by borrow, so the allocation is one per distinct kind
                // rather than one per node: a buffer holds tens of kinds and
                // thousands of nodes, and every one of those strings was
                // allocated to be dropped by `entry`.
                let counted = if in_closure {
                    scratch.clear();
                    scratch.push_str(CLOSURE_PREFIX);
                    scratch.push_str(kind);
                    scratch.as_str()
                } else {
                    kind
                };
                if let Some(count) = facts.node_counts.get_mut(counted) {
                    *count += 1;
                } else {
                    facts.node_counts.insert(counted.to_string(), 1);
                }
            }
        }
        if node.is_named()
            && kind == "identifier"
            && let Ok(text) = node.utf8_text(source.as_bytes())
        {
            // A parameter is a bare identifier in Python and JavaScript, so a
            // function that gains its first one gains no token at all: the
            // parentheses were already there and the comma only arrives with
            // the second. Leaving parameters out of the interface facts read
            // that as an expression edit, while the same change in C, which
            // spells a type beside the name, read as the signature change it
            // is.
            //
            // A placeholder rather than the name, because the name is not the
            // interface: positional callers cannot see it. Recording the name
            // here made renaming `n` to `count` a signature change, and, since
            // this branch is taken before the one that reads the changed node
            // kinds, made any rewrite that renamed a parameter along the way
            // report itself as a signature change and nothing else: the new
            // loop in it went unmentioned.
            if in_parameters {
                facts.interface_leaves.push(None);
            }

            // Looked up once for both questions: finding a node's parent walks
            // down from the root.
            let parent = node.parent();
            let binding = parent.is_some_and(|parent| local_binding(node, parent));
            if binding {
                facts.local_bindings.insert((scope, text));
            }
            facts.identifier_scopes.push(
                (binding
                    || (!ambiguous_references
                        && parent.is_some_and(|parent| local_reference(node, parent))))
                .then_some(scope),
            );
            facts.identifiers.push(text);
        }
        if node.child_count() == 0
            && kind != "identifier"
            && !is_comment
            && let Ok(text) = node.utf8_text(source.as_bytes())
        {
            if in_parameters {
                facts.interface_leaves.push(Some((kind, text)));
            }
            facts.leaves.push((kind, text));
        }

        // A closure's own parameters are not the enclosing function's, so the
        // closure flag is resolved first and then suppresses the parameter one
        // for the whole subtree beneath it.
        //
        // A catch clause's parameter is the same: Java spells it
        // `catch_formal_parameter` and C++ a `parameter_list`, and reading it
        // as the enclosing function's made adding a try/catch a signature
        // change, a branch taken before the one that would have called it
        // control flow. Only the parameter: shielding the handler too hid the
        // signature of a function declared inside it.
        let child_in_closure = in_closure || closure_kind(kind);
        let child_opaque_parameters = opaque_parameters || child_in_closure;
        let catch_body = (kind == "catch_clause")
            .then(|| node.child_by_field_name("body").map(|body| body.id()));

        // Through a cursor, not `child(index)`, which walks the siblings from
        // the first on every call: a module of a few hundred statements made
        // this loop quadratic in them.
        let pushed_from = stack.len();
        stack.extend(node.children(&mut cursor).map(|child| {
            let opaque =
                child_opaque_parameters || catch_body.is_some_and(|body| body != Some(child.id()));
            Frame {
                node: child,
                in_parameters: !opaque && (in_parameters || kind.contains("parameter")),
                in_closure: child_in_closure,
                opaque_parameters: opaque,
                in_binding: in_binding || binding == Some(child.id()),
                depth: depth + 1,
                scope,
                ambiguous_references: ambiguous_references
                    || matches!(
                        kind,
                        "parameters"
                            | "formal_parameters"
                            | "parameter_list"
                            | "lambda_parameters"
                            | "list_comprehension"
                            | "set_comprehension"
                            | "dictionary_comprehension"
                            | "generator_expression"
                    ),
            }
        }));
        if definition {
            let parts = definition_parts(node);
            for frame in &mut stack[pushed_from..] {
                if !inside_definition(frame.node, &parts) {
                    frame.scope = outer;
                }
            }
        }
        stack[pushed_from..].reverse();
    }
    facts
}
