//! Which `mod` declarations build their module only for tests, read from
//! the `#[cfg(..)]` attributes on them, which the index does not show.

use super::Source;
use super::tokens::{COMPOUND_ASSIGNMENTS, Kind, Token};
use crate::scip::Range;

/// The keywords that declare a type with fields.
const TYPE_KEYWORDS: &[&str] = &["struct", "enum", "union"];

/// A `mod name;` or `mod name { .. }` as its text writes it.
#[derive(Debug)]
pub struct ModuleDeclaration {
    /// Where it writes the module's name.
    pub name: Range,
    /// One of its attributes is a `cfg` that holds only when `test` does:
    /// `#[cfg(test)]`, `#[cfg(all(test, ..))]`, but not `#[cfg(any(test,
    /// ..))]`.
    pub for_tests: bool,
}

/// What attributed code is, chosen once from its first keyword. It decides
/// which operator, if any, starts a value that can use blocks as operands.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Head {
    /// `let`, `const` or `static`: `=` starts the initializer, and a `let`
    /// pattern's braces do not end the statement.
    Binding,
    /// `type`: its `=` is followed by a type, whose commas sit inside
    /// generic arguments, not by a value.
    TypeAlias,
    /// A function, type, `impl`, module or other item, with no value of its
    /// own to start.
    Item,
    /// An expression statement, where any assignment operator outside an
    /// expression or a condition starts the assigned value.
    Expression,
}

impl Source {
    /// Whether the definition starts with a test attribute. SCIP's enclosing
    /// range starts at its outer attributes, including stacked attributes.
    pub fn test_definition(&self, range: Range) -> bool {
        let Some(tokens) = self.tokens_in(range) else {
            return false;
        };
        let (attributes, _) = self.attributes(tokens, 0);
        attributes.iter().any(|attr| {
            self.is_cfg_for_tests(attr)
                || attr
                    .iter()
                    .take_while(|t| t.kind == Kind::Ident || self.is(**t, "::"))
                    .last()
                    .is_some_and(|t| self.is(*t, "test"))
        })
    }

    /// Every `mod` declaration, in order.
    pub fn module_declarations(&self) -> Vec<ModuleDeclaration> {
        let tokens = &self.tokens;
        let mut declarations = Vec::new();
        // Whether an attribute read since the last item asks for tests.
        let mut for_tests = false;
        let mut at = 0;
        while at < tokens.len() {
            let token = tokens[at];
            let next = tokens.get(at + 1).copied();
            if self.attribute_at(tokens, at) {
                let (attributes, end) = self.attributes(tokens, at);
                for_tests |= attributes.iter().any(|attr| self.is_cfg_for_tests(attr));
                at = end;
                continue;
            }
            if self.is(token, "pub") {
                at = self.past_visibility(at).unwrap_or(at + 1);
                continue;
            }
            if self.is(token, "mod")
                && let Some(name) = next.filter(|t| t.kind == Kind::Ident)
                && tokens
                    .get(at + 2)
                    .is_some_and(|t| self.is(*t, ";") || self.is(*t, "{"))
            {
                declarations.push(ModuleDeclaration {
                    name: self.range(name.start, name.end),
                    for_tests,
                });
            }
            for_tests = false;
            at += 1;
        }
        declarations
    }

    /// What each outer attribute list with a `cfg` that holds only when
    /// `test` does is written on, at any depth: an item, a statement, a
    /// block, an expression or a match arm, from after the attributes to its
    /// end.
    pub fn test_regions(&self) -> Vec<Range> {
        let tokens = &self.tokens;
        let mut regions = Vec::new();
        let mut at = 0;
        while at < tokens.len() {
            if !self.attribute_at(tokens, at) {
                at += 1;
                continue;
            }
            let (attributes, end) = self.attributes(tokens, at);
            at = end;
            let for_tests = attributes.iter().any(|attr| self.is_cfg_for_tests(attr));
            if for_tests && let Some(end) = self.attributed_end(at) {
                regions.push(self.range(tokens[at].start, tokens[end].end));
            }
        }
        regions
    }

    /// The bodies guarded by an inner `#![cfg(..)]` that requires `test`.
    pub fn inner_test_regions(&self) -> Vec<Range> {
        self.tokens
            .windows(3)
            .enumerate()
            .filter_map(|(at, prefix)| {
                if !self.is(prefix[0], "#") || !self.is(prefix[1], "!") || !self.is(prefix[2], "[")
                {
                    return None;
                }
                let close = self.matching(at + 2)?;
                if !self.is_cfg_for_tests(&self.tokens[at + 3..close]) {
                    return None;
                }
                let Some((open, delimiter)) = self.enclosing_group(at) else {
                    return Some(self.whole());
                };
                if !self.is(delimiter, "{") {
                    return None;
                }
                let end = self.matching(open)?;
                Some(self.range(delimiter.start, self.tokens[end].end))
            })
            .collect()
    }

    /// Whether `tokens` open an attribute, `#[`, at `at`.
    fn attribute_at(&self, tokens: &[Token], at: usize) -> bool {
        tokens.get(at).is_some_and(|t| self.is(*t, "#"))
            && tokens.get(at + 1).is_some_and(|t| self.is(*t, "["))
    }

    /// The attributes stacked at `at` in `tokens`, each as the tokens
    /// between its brackets, and the index past the last. An attribute whose
    /// `[` never closes is left out and ends the stack at the end of
    /// `tokens`: nothing after it can be read as code.
    pub(super) fn attributes<'t>(
        &self,
        tokens: &'t [Token],
        mut at: usize,
    ) -> (Vec<&'t [Token]>, usize) {
        let mut attributes = Vec::new();
        while self.attribute_at(tokens, at) {
            let Some(close) = self.matching_in(tokens, at + 1) else {
                return (attributes, tokens.len());
            };
            attributes.push(&tokens[at + 2..close]);
            at = close + 1;
        }
        (attributes, at)
    }

    /// Tokens before `at` in reverse order, skipping the contents of
    /// bracketed groups.
    fn preceding_level(&self, at: usize) -> impl Iterator<Item = (usize, Token)> {
        let mut depth = 0usize;
        self.tokens[..at]
            .iter()
            .copied()
            .enumerate()
            .rev()
            .filter(move |&(_, token)| match token.kind {
                Kind::Open if depth > 0 => {
                    depth -= 1;
                    false
                }
                Kind::Close => {
                    depth += 1;
                    depth == 1
                }
                _ => depth == 0,
            })
    }

    fn enclosing_group(&self, at: usize) -> Option<(usize, Token)> {
        self.preceding_level(at)
            .find(|&(_, token)| token.kind == Kind::Open)
    }

    fn enclosing_brace(&self, at: usize) -> Option<usize> {
        self.enclosing_group(at)
            .and_then(|(open, token)| self.is(token, "{").then_some(open))
    }

    fn declaration_keyword(&self, open: usize, keywords: &[&str]) -> Option<&str> {
        let mut angles = 0usize;
        for (at, token) in self.preceding_level(open) {
            match self.text(token) {
                "{" | ";" | "=>" => break,
                "}" | "=" if angles == 0 => break,
                ">" => angles += 1,
                "<" => angles = angles.saturating_sub(1),
                keyword
                    if angles == 0
                        && keywords.contains(&keyword)
                        && self.tokens[at + 1].kind == Kind::Ident =>
                {
                    return Some(keyword);
                }
                _ => {}
            }
        }
        None
    }

    /// The declaration around a field or parameter establishes whether it
    /// contains a type. A named field in a struct expression contains a value.
    fn field_context(&self, at: usize) -> Option<FieldContext> {
        // A field's visibility comes before its name.
        let at = self.past_visibility(at)?;
        let (open, delimiter) = self.enclosing_group(at)?;
        if self.is(delimiter, "(") {
            let function_pointer = open > 0 && self.is(self.tokens[open - 1], "fn");
            return (function_pointer
                || self.declaration_keyword(open, &["fn", "struct"]).is_some()
                || self.enum_variant_fields(open))
            .then_some(FieldContext::Type);
        }
        let Some([name, colon, ..]) = self.tokens.get(at..) else {
            return None;
        };
        if !self.is(delimiter, "{")
            || !matches!(name.kind, Kind::Ident | Kind::Literal)
            || !self.is(*colon, ":")
        {
            return None;
        }
        if self.declaration_keyword(open, TYPE_KEYWORDS).is_some() || self.enum_variant_fields(open)
        {
            Some(FieldContext::Type)
        } else {
            Some(FieldContext::Expression)
        }
    }

    fn enum_variant_fields(&self, open: usize) -> bool {
        open.checked_sub(2).is_some_and(|before_name| {
            self.tokens[open - 1].kind == Kind::Ident
                && matches!(self.text(self.tokens[before_name]), "{" | "," | "]")
                && self.enclosing_brace(open).is_some_and(|parent| {
                    self.declaration_keyword(parent, TYPE_KEYWORDS) == Some("enum")
                })
        })
    }

    /// A qualified path starts where an operand may start and ends its
    /// angle list before `::`, as in `<Map<A, B> as Make>::new()`.
    fn qualified_path_end(&self, at: usize) -> Option<usize> {
        let shift = at > 0
            && self.is(self.tokens[at - 1], "<")
            && self.tokens[at - 1].end == self.tokens[at].start
            && self.ends_operand_before(at - 1);
        if shift || self.ends_operand_before(at) {
            return None;
        }
        self.past_angles(at)
            .filter(|&end| self.tokens.get(end).is_some_and(|t| self.is(*t, "::")))
    }

    /// The closing pipe when `at` is inside a closure's parameter list.
    fn closure_parameter_end(&self, at: usize) -> Option<usize> {
        let (open, token) = self.preceding_level(at).find(|&(_, token)| {
            token.kind == Kind::Open || matches!(self.text(token), "|" | ";" | "=>")
        })?;
        if !self.is(token, "|")
            || self.ends_operand_before(open)
            || (open > 0 && self.is(self.tokens[open - 1], ">"))
        {
            return None;
        }
        let close = self.past_closure_parameters(open)? - 1;
        (at < close).then_some(close)
    }

    /// The last token of what attributes ending before `start` are written
    /// on: up to a `;` or `,`, the bracket that closes around it, or a
    /// braced block nothing continues. Initializers, assignments and fields
    /// can use blocks as operands. A comma ends nothing inside closure
    /// parameters or generic arguments. In an expression `x<y` compares;
    /// generic arguments follow `::` or occur inside a qualified path or
    /// a cast type. A block in a condition is an operand when no operand
    /// or open range precedes it. The `for` of an impl header or a
    /// `for<'a>` bound starts no condition. The braces of a pattern end
    /// nothing.
    fn attributed_end(&self, start: usize) -> Option<usize> {
        let tokens = &self.tokens;
        let mut at = start;
        // Inside the condition of an `if`, `while`, `match` or `for`.
        let mut condition = false;
        // An `impl` header, whose `for` names the type, not a loop.
        let mut impl_header = false;

        let parameter_end = self.closure_parameter_end(start);
        let field = if parameter_end.is_some() {
            Some(FieldContext::Type)
        } else {
            self.field_context(start)
        };
        let mut expression = field == Some(FieldContext::Expression);
        let head = self.head(self.past_visibility(start)?);
        let mut statement = head == Head::Binding;
        let mut closure_body = false;

        // Inside a pattern, whose braces destructure a struct and end nothing:
        // an arm's before its `=>`, a `let`'s in a condition before its `=`, a
        // `for` loop's before its `in`.
        let mut pattern = self.in_match_arms(start);
        while let Some(&token) = tokens.get(at) {
            if parameter_end == Some(at) {
                break;
            }
            match token.kind {
                Kind::Close => break,
                Kind::Open if pattern && self.is(token, "{") => at = self.matching(at)? + 1,
                Kind::Open => {
                    let operand = condition
                        && self.is(token, "{")
                        && !self.ends_operand_before(at)
                        && !(at > 0 && self.is(tokens[at - 1], ".."));
                    let close = self.matching(at)?;
                    at = close + 1;
                    if operand {
                        continue;
                    }
                    if self.is(token, "{") {
                        condition = false;
                        impl_header = false;
                    }
                    let continued = tokens
                        .get(at)
                        .is_some_and(|t| matches!(self.text(*t), "else" | "." | "?" | ";" | ","));
                    if self.is(token, "{")
                        && !continued
                        && !statement
                        && !closure_body
                        && field.is_none()
                    {
                        return Some(close);
                    }
                }
                _ if matches!(self.text(token), ";" | ",") => return Some(at),
                // An arm's leading `|` comes before its first alternative.
                _ if at == start && self.is(token, "|") && self.in_match_arms(start) => at += 1,
                _ if matches!(self.text(token), "|" | "||")
                    && (at == start || !self.ends_operand_before(at)) =>
                {
                    let parameters_end = if self.is(token, "|") {
                        self.past_closure_parameters(at)
                    } else {
                        Some(at + 1)
                    };
                    if let Some(end) = parameters_end {
                        at = end;

                        // Both closure forms own their body, braced or not;
                        // only a return type, read as a type, waits for it.
                        closure_body = true;
                        expression = tokens.get(at).is_none_or(|t| !self.is(*t, "->"));
                    } else {
                        at += 1;
                    }
                }
                _ if (expression || condition) && self.is(token, "as") => {
                    at = self.past_cast_type(tokens, at + 1);
                }
                _ if self.is(token, "<") => {
                    let previous = at.checked_sub(1).map(|p| tokens[p]);
                    let turbofish = previous.is_some_and(|t| self.is(t, "::"));
                    let type_arguments = !expression
                        && !condition
                        && (head != Head::Expression
                            || field == Some(FieldContext::Type)
                            || closure_body
                            || previous.is_some_and(|t| t.end == token.start));
                    let end = if turbofish || type_arguments {
                        self.past_angles(at)
                    } else {
                        self.qualified_path_end(at)
                    };
                    at = end.unwrap_or(at + 1);
                }
                _ => {
                    pattern = match self.text(token) {
                        "=" | "=>" | "in" => false,
                        "let" => true,
                        _ => pattern,
                    };
                    if self.is(token, "=>") {
                        expression = true;
                        condition = false;
                        closure_body = false;
                    } else if self.starts_value(head, token, expression || condition) {
                        // An assignment statement's value can use blocks as
                        // operands, like an initializer.
                        expression = true;
                        statement = true;
                    }
                    impl_header |= self.is(token, "impl");
                    let looping = self.is(token, "for")
                        && !impl_header
                        && !tokens.get(at + 1).is_some_and(|t| self.is(*t, "<"));
                    pattern |= looping;
                    condition |= looping || matches!(self.text(token), "if" | "while" | "match");
                    at += 1;
                }
            }
        }
        at.checked_sub(1).filter(|&end| end >= start)
    }

    /// What the code starting at token `at` is, read from its keyword. A
    /// `const` that starts a function is an item, not a binding.
    fn head(&self, at: usize) -> Head {
        let text = |at: usize| self.tokens.get(at).map(|t| self.text(*t));
        match text(at) {
            Some("const") if matches!(text(at + 1), Some("fn" | "unsafe" | "async" | "extern")) => {
                Head::Item
            }
            Some("let" | "const" | "static") => Head::Binding,
            Some("type") => Head::TypeAlias,
            Some(
                "fn" | "struct" | "enum" | "union" | "trait" | "impl" | "mod" | "use" | "extern"
                | "macro_rules",
            ) => Head::Item,
            _ => Head::Expression,
        }
    }

    /// Whether `token`, met outside any bracket of code with `head`, starts
    /// the value of a binding or an assignment, which can use blocks as
    /// operands. `nested` says whether it sits in an expression or a
    /// condition already, where an assignment operator starts nothing.
    fn starts_value(&self, head: Head, token: Token, nested: bool) -> bool {
        let text = self.text(token);
        match head {
            Head::Binding => text == "=",
            Head::Expression => !nested && (text == "=" || COMPOUND_ASSIGNMENTS.contains(&text)),
            Head::TypeAlias | Head::Item => false,
        }
    }

    /// Whether `at` is directly inside the braces of a `match`, among its
    /// arms. Those braces follow the scrutinee, which ends an operand; a
    /// block that is itself the scrutinee, or part of it, follows `match`
    /// or an operator.
    fn in_match_arms(&self, at: usize) -> bool {
        self.enclosing_brace(at).is_some_and(|brace| {
            self.ends_operand_before(brace)
                && self
                    .preceding_level(brace)
                    .find(|&(_, t)| {
                        t.kind == Kind::Open || matches!(self.text(t), "match" | ";" | "}")
                    })
                    .is_some_and(|(_, t)| self.is(t, "match"))
        })
    }

    /// The index past the `|` that closes closure parameters opened at
    /// `open`, or `None` when the enclosing bracket closes first, as after
    /// the leading `|` of an arm in a macro's arguments.
    fn past_closure_parameters(&self, open: usize) -> Option<usize> {
        let mut at = open + 1;
        while let Some(&t) = self.tokens.get(at) {
            if t.kind == Kind::Close {
                return None;
            }
            at = if t.kind == Kind::Open {
                self.matching(at)? + 1
            } else {
                at + 1
            };
            if self.is(t, "|") {
                return Some(at);
            }
        }
        None
    }

    /// Whether the configuration can include this region only with `test`.
    fn is_cfg_for_tests(&self, tokens: &[Token]) -> bool {
        self.cfg_excludes(tokens, false) && !self.cfg_excludes(tokens, true)
    }

    fn cfg_excludes(&self, tokens: &[Token], test: bool) -> bool {
        match tokens {
            [cfg, open, arguments @ .., close] if self.is(*open, "(") && self.is(*close, ")") => {
                let predicates = self.predicates(arguments);
                match self.text(*cfg) {
                    "cfg" => match predicates.as_slice() {
                        [predicate] => self.cfg_truth(predicate, test, false),
                        _ => false,
                    },
                    "cfg_attr" => predicates.split_first().is_some_and(|(predicate, attrs)| {
                        self.cfg_truth(predicate, test, true)
                            && attrs.iter().any(|attr| self.cfg_excludes(attr, test))
                    }),
                    _ => false,
                }
            }
            _ => false,
        }
    }

    /// Whether the predicate is provably `expected` for this value of `test`.
    fn cfg_truth(&self, tokens: &[Token], test: bool, expected: bool) -> bool {
        match tokens {
            [name] => self.is(*name, "test") && test == expected,
            [operator, open, inner @ .., close] if self.is(*open, "(") && self.is(*close, ")") => {
                let predicates = self.predicates(inner);
                let holds = |p: &&[Token]| self.cfg_truth(p, test, expected);
                match (self.text(*operator), expected) {
                    ("all", true) | ("any", false) => predicates.iter().all(holds),
                    ("all", false) | ("any", true) => predicates.iter().any(holds),
                    ("not", _) => match predicates.as_slice() {
                        [predicate] => self.cfg_truth(predicate, test, !expected),
                        _ => false,
                    },
                    _ => false,
                }
            }
            _ => false,
        }
    }

    /// The predicates a comma-separated list writes, by its commas outside
    /// brackets.
    fn predicates<'t>(&self, tokens: &'t [Token]) -> Vec<&'t [Token]> {
        let mut depth = 0i32;
        tokens
            .split(|token| {
                match token.kind {
                    Kind::Open => depth += 1,
                    Kind::Close => depth -= 1,
                    _ => {}
                }
                depth == 0 && self.is(*token, ",")
            })
            .filter(|predicate| !predicate.is_empty())
            .collect()
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum FieldContext {
    Type,
    Expression,
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Each `mod` declaration's name, and whether it builds only for tests.
    fn declared(text: &str) -> Vec<(String, bool)> {
        let source = Source::new(text.into());
        source
            .module_declarations()
            .into_iter()
            .map(|declaration| {
                let start = source.offset(declaration.name.start).unwrap();
                let end = source.offset(declaration.name.end).unwrap();
                (text[start..end].to_owned(), declaration.for_tests)
            })
            .collect()
    }

    #[test]
    fn definition_attributes_distinguish_namespaced_tests_from_other_macros() {
        for (declaration, expected) in [
            (
                "#[inline] #[tokio::test(flavor = \"current_thread\")] async fn f() {}",
                true,
            ),
            ("#[cfg(all(test, unix))] fn helper() {}", true),
            ("#[cfg(any(test, unix))] fn helper() {}", false),
            ("#[macro_name(test)] fn production() {}", false),
        ] {
            let source = Source::new(declaration.to_owned());
            assert_eq!(
                source.test_definition(source.whole()),
                expected,
                "{declaration}"
            );
        }
    }

    #[test]
    fn a_cfg_that_implies_test_builds_a_module_only_for_tests() {
        let text = "#[cfg(test)]\nmod support;\n\
                    #[cfg(all(test, feature = \"slow\"))]\npub(crate) mod soak {\n    mod deep;\n}\n\
                    #[cfg(any(test))]\npub(in crate::a) mod only;\n\
                    #[cfg(test)]\n// a note\n/// docs\n#[path = \"x.rs\"]\nmod moved;\n\
                    #[cfg(all(feature = \"a\", any(test, all(test, unix))))]\nmod nested;\n";
        assert_eq!(
            declared(text),
            [
                ("support".to_owned(), true),
                ("soak".to_owned(), true),
                ("deep".to_owned(), false),
                ("only".to_owned(), true),
                ("moved".to_owned(), true),
                ("nested".to_owned(), true),
            ]
        );
    }

    /// The text of each region `find` finds in `text`.
    fn found(text: &str, find: fn(&Source) -> Vec<Range>) -> Vec<&str> {
        let source = Source::new(text.into());
        find(&source)
            .into_iter()
            .map(|region| {
                let start = source.offset(region.start).unwrap();
                let end = source.offset(region.end).unwrap();
                &text[start..end]
            })
            .collect()
    }

    /// The text of each region `test_regions` finds.
    fn regions(text: &str) -> Vec<&str> {
        found(text, Source::test_regions)
    }

    #[test]
    fn statements_and_blocks_under_a_test_cfg_are_test_regions() {
        let text = "fn caller() {\n    #[cfg(test)] { helper(); }\n    real();\n\
                    #[cfg(all(test, unix))]\n    #[inline] let x = make(a, b);\n\
                    #[cfg(test)] if a { b() } else { c() }\n    #[cfg(test)] S { f: g() }.call()?;\n\
                    #[cfg(not(test))] other();\n    match v { #[cfg(test)] A => one(), B => two() }\n}\n";
        assert_eq!(
            regions(text),
            [
                "{ helper(); }",
                "let x = make(a, b);",
                "if a { b() } else { c() }",
                "S { f: g() }.call()?;",
                "A => one(),",
            ]
        );
        assert_eq!(regions("fn f() { #[cfg(test)] tail() }"), ["tail()"]);
        let text = "fn f() {\n    #[cfg(test)] if { condition() } { helper(); } else if x == { y } { z() }\n    \
                    #[cfg(test)] while { more() } { step(); }\n    #[cfg(test)] if a { b() } { c() }\n\
                    #[cfg(test)] if x<y { step(); } production();\n}\n";
        assert_eq!(
            regions(text),
            [
                "if { condition() } { helper(); } else if x == { y } { z() }",
                "while { more() } { step(); }",
                "if a { b() }",
                "if x<y { step(); }",
            ]
        );
    }

    #[test]
    fn blocks_in_initializers_do_not_end_the_statement() {
        let text = "fn f() {\n    #[cfg(test)] let _x = { helper() } + helper();\n    production();\n\
                    #[cfg(test)] let Some(x) = make() else { return };\n    after();\n\
                    #[cfg(test)] let S { a } = s;\n    after();\n\
                    #[cfg(test)] x = { 1 } + 2;\n    after();\n\
                    #[cfg(test)] x += { 1 } + 2;\n    after();\n\
                    #[cfg(test)] x |= { 1 } | 2;\n    after();\n\
                    #[cfg(test)] while let Some(x) = { it } { step(); }\n    after();\n}\n\
                    #[cfg(test)] pub const VALUE: u8 = { 1 } + 2;\n\
                    #[cfg(test)] pub const fn helper() -> u8 { 1 }\n\
                    fn production() { S { #[cfg(test)] test: { helper() } + helper(), real: 3 };\n\
                    let _ = (#[cfg(test)] || { helper() } + helper(), 3);\n\
                    let _ = (#[cfg(test)] || -> u8 { helper() } + helper(), 3);\n\
                    #[cfg(test)] let f = (|| -> i32 { helper() })();\n    after(); }";
        assert_eq!(
            regions(text),
            [
                "let _x = { helper() } + helper();",
                "let Some(x) = make() else { return };",
                "let S { a } = s;",
                "x = { 1 } + 2;",
                "x += { 1 } + 2;",
                "x |= { 1 } | 2;",
                "while let Some(x) = { it } { step(); }",
                "pub const VALUE: u8 = { 1 } + 2;",
                "pub const fn helper() -> u8 { 1 }",
                "test: { helper() } + helper(),",
                "|| { helper() } + helper(),",
                "|| -> u8 { helper() } + helper(),",
                "let f = (|| -> i32 { helper() })();",
            ]
        );
    }

    #[test]
    fn test_predicates_can_have_trailing_commas_and_negations() {
        let text = "#[cfg(test,)] fn one() {}\n\
                    #[cfg(not(not(test)))] fn two() {}\n\
                    #[cfg_attr(not(test), cfg(any()))] fn three() {}\n\
                    #[cfg(any(test, unix))] fn production() {}\n\
                    #[cfg_attr(test, cfg(any()))] fn also_production() {}\n\
                    #[cfg_attr(not(test), derive(Debug), cfg(any()))] fn four() {}";
        assert_eq!(
            regions(text),
            [
                "fn one() {}",
                "fn two() {}",
                "fn three() {}",
                "fn four() {}"
            ]
        );
    }

    #[test]
    fn a_region_ends_at_the_body_after_a_range_or_an_impl_header() {
        let text = "fn f() {\n    #[cfg(test)] for _ in 0.. { break; }\n    production();\n\
                    #[cfg(test)] for _ in 0..={ n } { step(); }\n    after();\n}\n";
        assert_eq!(
            regions(text),
            ["for _ in 0.. { break; }", "for _ in 0..={ n } { step(); }"]
        );
        let text = "#[cfg(test)]\nimpl Marker for Holder<u8> {}\nfn production() {}\n\
                    #[cfg(test)]\nimpl<T> Marker for Wrap<T> where T: for<'a> Fn(&'a u8) -> Holder<u8> {}\n\
                    fn later() {}\n";
        assert_eq!(
            regions(text),
            [
                "impl Marker for Holder<u8> {}",
                "impl<T> Marker for Wrap<T> where T: for<'a> Fn(&'a u8) -> Holder<u8> {}",
            ]
        );
    }

    #[test]
    fn a_comma_in_generics_or_closure_parameters_does_not_end_a_region() {
        let text = "fn f() {\n    #[cfg(test)] consume::<A, B>(after());\n    production();\n\
                    #[cfg(test)] let m: Map<K, V> = Map::new();\n\
                    #[cfg(test)] let add = |a, b| a + b;\n    #[cfg(test)] let or = a | b, c;\n\
                    match v { #[cfg(test)] A if x < y => one(), B => two() }\n}\n\
                    #[cfg(test)]\nimpl<A, B> Marker for Pair<A, B> {}\nfn production() {}\n";
        assert_eq!(
            regions(text),
            [
                "consume::<A, B>(after());",
                "let m: Map<K, V> = Map::new();",
                "let add = |a, b| a + b;",
                "let or = a | b,",
                "A if x < y => one(),",
                "impl<A, B> Marker for Pair<A, B> {}",
            ]
        );
    }

    #[test]
    fn the_braces_of_a_pattern_do_not_end_a_region() {
        let text = "fn f() {\n    #[cfg(test)] if let S { a } = s { helper(a) }\n    production();\n\
                    #[cfg(test)] while let S { a } = s { step(a); }\n    after();\n\
                    #[cfg(test)] if let Some(x) = o && let S { a } = x { helper(a) } else { other() }\n\
                    #[cfg(test)] for S { a } in items { helper(a); }\n    after();\n\
                    match v { #[cfg(test)] S { a } => helper(a), T { b } => production(b) }\n\
                    match v { #[cfg(test)] S { a } if a > 0 => { helper(a) } T => production() }\n}\n";
        assert_eq!(
            regions(text),
            [
                "if let S { a } = s { helper(a) }",
                "while let S { a } = s { step(a); }",
                "if let Some(x) = o && let S { a } = x { helper(a) } else { other() }",
                "for S { a } in items { helper(a); }",
                "S { a } => helper(a),",
                "S { a } if a > 0 => { helper(a) }",
            ]
        );
    }

    #[test]
    fn a_comparison_in_a_match_arm_does_not_hide_the_arm_delimiter() {
        let text = "fn f() {\n    match v { #[cfg(test)] 0 => x<y, 1 => production(), \
                    #[cfg(test)] 2 => Map::<A, B>::new(), 3 => later() }\n}\n";
        assert_eq!(regions(text), ["0 => x<y,", "2 => Map::<A, B>::new(),"]);
    }

    #[test]
    fn a_match_arm_ends_at_its_comma_or_its_block() {
        let text = "fn f() {\n    match v { #[cfg(test)] | A => one(), B => two() }\n    \
                    let g = |x| x;\n    after();\n    \
                    match v { #[cfg(test)] A if c => { x() } B => two() }\n}\n";
        assert_eq!(regions(text), ["| A => one(),", "A if c => { x() }"]);

        // Read as closure parameters, `| A |` gives no closure body past the
        // arm's `=>`, so the arm still ends at its block.
        let text = "fn f() {\n    m!(#[cfg(test)] | A | B => { x } C => y);\n}\n";
        assert_eq!(regions(text), ["| A | B => { x }"]);
        let text = "fn f() {\n    m!(#[cfg(test)] | a);\n    let g = |x| x;\n}\n";
        assert_eq!(regions(text), ["| a"]);

        // In an arm a leading `|` opens no closure parameters, whose closing
        // `|` would be found in the next arm.
        let text = "fn f() {\n    match v { #[cfg(test)] | A => { x }, B | C => y }\n    \
                    let r = match v { A => 1, #[cfg(test)] | B => { 2 } C | D => 3 };\n}\n";
        assert_eq!(regions(text), ["| A => { x },", "| B => { 2 }"]);
        // A block after a match is not among its arms.
        let text =
            "fn f() {\n    match v { A => 1 }\n    let g = { #[cfg(test)] |a, b| a + b };\n}\n";
        assert_eq!(regions(text), ["|a, b| a + b"]);
        // Nor is a closure in a block that is the scrutinee.
        let text =
            "fn f() {\n    match { #[cfg(test)] |a: i32, b: i32| helper(a, b) } { _ => () }\n}\n";
        assert_eq!(regions(text), ["|a: i32, b: i32| helper(a, b)"]);
    }

    #[test]
    fn the_value_of_a_type_alias_is_a_type() {
        let text = "#[cfg(test)] type Pair = Result<A, B>;\nfn production() {}\n\
                    #[cfg(test)] pub type Map2 = Map<K, Vec<V>>;\n\
                    impl T for S { #[cfg(test)] type Out = Map<A, B>; fn real() {} }\n\
                    #[cfg(test)] const M: Map<A, B> = Map::<A, B>::new();\n\
                    #[cfg(test)] static N: Map<A, B> = make(x<y, z);\n";
        assert_eq!(
            regions(text),
            [
                "type Pair = Result<A, B>;",
                "pub type Map2 = Map<K, Vec<V>>;",
                "type Out = Map<A, B>;",
                "const M: Map<A, B> = Map::<A, B>::new();",
                "static N: Map<A, B> = make(x<y, z);",
            ]
        );
    }

    #[test]
    fn a_semicolon_ends_what_looked_like_generic_arguments() {
        let text = "fn f() {\n    #[cfg(test)] foo(a)<b; c(d, e)>f;\n}\n";
        assert_eq!(regions(text), ["foo(a)<b;"]);
    }

    #[test]
    fn an_attributed_closure_ends_before_the_next_tuple_element() {
        let text = "fn f(x: u8, y: u8) {\n\
                        let _ = (#[cfg(test)] || x<y, x>production());\n\
                        let _ = (#[cfg(test)] |a, b| a<b, x>production());\n\
                        let _ = (#[cfg(test)] |(A | B,)| -> Map<A, B> { make() }, production());\n\
                    }";
        assert_eq!(
            regions(text),
            [
                "|| x<y,",
                "|a, b| a<b,",
                "|(A | B,)| -> Map<A, B> { make() },",
            ]
        );
    }

    #[test]
    fn field_initializers_and_field_types_obey_different_angle_syntax() {
        let text = "struct S { #[cfg(test)] extra: Map<A, B>, real: bool }\n\
                    enum E { Variant { #[cfg(test)] extra: Map<A, B>, real: bool } }\n\
                    struct G<const N: usize = { 1 }> { #[cfg(test)] extra: Map <A, B>, real: bool }\n\
                    struct P { #[cfg(test)] pub extra: Map <A, B>, real: bool }\n\
                    struct Q { #[cfg(test)] pub(crate) extra: Map <A, B>, real: bool }\n\
                    fn f(x: u8, y: u8) {\n\
                        let union = S { #[cfg(test)] extra: x<y, real: production() };\n\
                        let _ = E::Variant { #[cfg(test)] extra: x<y, real: x>production() };\n\
                        let _ = Tuple { #[cfg(test)] 0: x<y, 1: production() };\n\
                        let _ = S { #[cfg(test)] extra: Map::<A<B, C>, D>::new(), real: true };\n\
                        let _ = S { #[cfg(test)] extra: <Map<A, B> as Make>::new(), real: true };\n\
                        let _ = S { #[cfg(test)] extra: <Flag<{ x < y }, B> as Make>::new(), real: true };\n\
                        let _ = S { #[cfg(test)] extra: p as *const Map<A, B>, real: true };\n\
                    }";
        assert_eq!(
            regions(text),
            [
                "extra: Map<A, B>,",
                "extra: Map<A, B>,",
                "extra: Map <A, B>,",
                "pub extra: Map <A, B>,",
                "pub(crate) extra: Map <A, B>,",
                "extra: x<y,",
                "extra: x<y,",
                "0: x<y,",
                "extra: Map::<A<B, C>, D>::new(),",
                "extra: <Map<A, B> as Make>::new(),",
                "extra: <Flag<{ x < y }, B> as Make>::new(),",
                "extra: p as *const Map<A, B>,",
            ]
        );
    }

    #[test]
    fn a_spaced_angle_in_a_parameter_or_alias_opens_type_arguments() {
        assert_eq!(
            regions("fn f(a: u8, #[cfg(test)] b: Map <K, V>, c: u8) {}"),
            ["b: Map <K, V>,"]
        );
        assert_eq!(
            regions("type F = fn(#[cfg(test)] Map <K, V>, u8);"),
            ["Map <K, V>,"]
        );
        assert_eq!(
            regions("struct T(#[cfg(test)] Map <K, V>, u8);"),
            ["Map <K, V>,"]
        );
        assert_eq!(
            regions("enum E { V(#[cfg(test)] Map <K, V>, u8) }"),
            ["Map <K, V>,"]
        );
        let text = "fn f() {\n    #[cfg(test)] let m: Map <K, V> = make();\n}\n\
                    #[cfg(test)] type P = Result <A, B>;\n\
                    #[cfg(test)] impl <A, B> Marker for Pair <A, B> {}\n";
        assert_eq!(
            regions(text),
            [
                "let m: Map <K, V> = make();",
                "type P = Result <A, B>;",
                "impl <A, B> Marker for Pair <A, B> {}",
            ]
        );
        // A closure's return type, read before its body starts.
        assert_eq!(
            regions("fn f() { let _ = (#[cfg(test)] |x| -> Map <K, V> { x }, 3); }"),
            ["|x| -> Map <K, V> { x },"]
        );
    }

    #[test]
    fn the_last_closure_parameter_ends_at_the_closing_pipe() {
        assert_eq!(
            regions("fn f() { let g = |a, #[cfg(test)] b: u8| body(b); }"),
            ["b: u8"]
        );

        // A pipe after a closing angle, or after an operand, is an operator,
        // not the start of a closure's parameters.
        assert_eq!(
            regions("fn f() { let _ = S { f: |x: Vec<u8>| x, #[cfg(test)] g: |y| y }; }"),
            ["g: |y| y"]
        );
        assert_eq!(
            regions("fn f() { let _ = (a | #[cfg(test)] b | c, d); }"),
            ["b | c,"]
        );
        // A parameter's type is a type up to the closing pipe.
        assert_eq!(
            regions("fn f() { let g = |a, #[cfg(test)] b: Map <K, V>| body(b); }"),
            ["b: Map <K, V>"]
        );
    }

    /// The text of each region `inner_test_regions` finds.
    fn inner_regions(text: &str) -> Vec<&str> {
        found(text, Source::inner_test_regions)
    }

    #[test]
    fn an_inner_test_cfg_guards_its_enclosing_braces_or_file() {
        assert!(inner_regions("#![cfg(any(test, unix))]\nfn p() {}").is_empty());
        assert_eq!(
            inner_regions("mod m { #![cfg(test)] fn a() {} }"),
            ["{ #![cfg(test)] fn a() {} }"]
        );
        let text = "#![cfg(test)]\nfn p() {}\n";
        assert_eq!(inner_regions(text), [text]);
        // Only braces or the file are guarded by an inner attribute.
        assert!(inner_regions("m!(#![cfg(test)]);").is_empty());
    }

    #[test]
    fn only_an_outer_cfg_implying_test_marks_a_declaration() {
        // An inner `#![cfg(test)]` is not read here: it guards the whole file,
        // so `plain` builds only for tests, and `from_index` marks it through
        // `inner_test_regions`.
        let text = "#![cfg(test)]\nmod plain;\n\
                    #[cfg(any(test, feature = \"fuzz\"))]\nmod fuzzing;\n\
                    #[cfg(not(test))]\nmod real;\n\
                    #[cfg(all(not(test), unix))]\nmod unix_only;\n\
                    #[cfg(any())]\nmod never;\n\
                    #[cfg_attr(test, path = \"t.rs\")]\nmod switched;\n\
                    #[cfg(test)]\nfn helper() {}\nmod after;\n\
                    #[cfg(test)]\nuse a::b;\nmod later;\n\
                    macro_rules! m { ($name:ident) => { #[cfg(test)] mod $name; } }\n";
        assert_eq!(
            declared(text),
            [
                ("plain".to_owned(), false),
                ("fuzzing".to_owned(), false),
                ("real".to_owned(), false),
                ("unix_only".to_owned(), false),
                ("never".to_owned(), false),
                ("switched".to_owned(), false),
                ("after".to_owned(), false),
                ("later".to_owned(), false),
            ]
        );
        // Text that stops inside an attribute.
        assert_eq!(declared("mod a;\n#[cfg(test"), [("a".to_owned(), false)]);
        assert!(regions("#[cfg(test)] #[inline").is_empty());
    }
}
