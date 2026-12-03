//! Which `mod` declarations build their module only for tests, read from
//! the `#[cfg(..)]` attributes on them, which the index does not show.

use super::Source;
use super::tokens::{Kind, Token};
use crate::scip::Range;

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

impl Source {
    /// Whether the definition starts with a test attribute. SCIP's enclosing
    /// range starts at its outer attributes, including stacked attributes.
    pub fn test_definition(&self, range: Range) -> bool {
        let Some(tokens) = self.tokens_in(range) else {
            return false;
        };
        let mut at = 0;
        while self.attribute_at(tokens, at) {
            let Some(end) = self.matching_in(tokens, at + 1) else {
                break;
            };
            let attr = &tokens[at + 2..end];
            if self.is_cfg_for_tests(attr)
                || attr
                    .iter()
                    .take_while(|t| t.kind == Kind::Ident || self.is(**t, "::"))
                    .last()
                    .is_some_and(|t| self.is(*t, "test"))
            {
                return true;
            }
            at = end + 1;
        }
        false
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
                let close = self.matching(at + 1).unwrap_or(tokens.len());
                for_tests |= self.is_cfg_for_tests(&tokens[at + 2..close]);
                at = close + 1;
                continue;
            }
            if self.is(token, "pub") {
                at = match next {
                    Some(open) if self.is(open, "(") => {
                        self.matching(at + 1).map_or(at + 1, |c| c + 1)
                    }
                    _ => at + 1,
                };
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
            let mut for_tests = false;
            while self.attribute_at(tokens, at) {
                let close = self.matching(at + 1).unwrap_or(tokens.len());
                for_tests |= self.is_cfg_for_tests(tokens.get(at + 2..close).unwrap_or(&[]));
                at = close + 1;
            }
            if for_tests && let Some(end) = self.attributed_end(at) {
                regions.push(self.range(tokens[at].start, tokens[end].end));
            }
        }
        regions
    }

    /// Whether `tokens` open an attribute, `#[`, at `at`.
    fn attribute_at(&self, tokens: &[Token], at: usize) -> bool {
        tokens.get(at).is_some_and(|t| self.is(*t, "#"))
            && tokens.get(at + 1).is_some_and(|t| self.is(*t, "["))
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

    fn enclosing_brace(&self, at: usize) -> Option<usize> {
        self.preceding_level(at)
            .find(|&(_, token)| token.kind == Kind::Open)
            .and_then(|(open, token)| self.is(token, "{").then_some(open))
    }

    fn record_keyword(&self, brace: usize) -> Option<&str> {
        let mut angles = 0usize;
        for (at, token) in self.preceding_level(brace) {
            match self.text(token) {
                "{" | ";" | "=>" => break,
                "}" | "=" if angles == 0 => break,
                ">" => angles += 1,
                "<" => angles = angles.saturating_sub(1),
                keyword @ ("struct" | "enum" | "union")
                    if angles == 0 && self.tokens[at + 1].kind == Kind::Ident =>
                {
                    return Some(keyword);
                }
                _ => {}
            }
        }
        None
    }

    /// `name: value` in a struct expression looks like a field definition
    /// until the enclosing braces identify the declaration.
    fn field_context(&self, mut at: usize) -> Option<FieldContext> {
        // A field's visibility comes before its name.
        if self.tokens.get(at).is_some_and(|t| self.is(*t, "pub")) {
            at += 1;
            if self.tokens.get(at).is_some_and(|t| self.is(*t, "(")) {
                at = self.matching(at)? + 1;
            }
        }
        let Some([name, colon, ..]) = self.tokens.get(at..) else {
            return None;
        };
        if !matches!(name.kind, Kind::Ident | Kind::Literal) || !self.is(*colon, ":") {
            return None;
        }
        let open = self.enclosing_brace(at)?;
        if self.record_keyword(open).is_some() || self.enum_variant_fields(open) {
            Some(FieldContext::Type)
        } else {
            Some(FieldContext::Expression)
        }
    }

    fn enum_variant_fields(&self, open: usize) -> bool {
        open.checked_sub(2).is_some_and(|before_name| {
            self.tokens[open - 1].kind == Kind::Ident
                && matches!(self.text(self.tokens[before_name]), "{" | "," | "]")
                && self
                    .enclosing_brace(open)
                    .is_some_and(|parent| self.record_keyword(parent) == Some("enum"))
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

    /// The last token of what attributes ending before `start` are written
    /// on: up to a `;` or `,`, the bracket that closes around it, or a
    /// braced block nothing continues. A comma ends nothing inside closure
    /// parameters or generic arguments. In an expression `x<y` compares;
    /// generic arguments follow `::` or occur inside a qualified path or
    /// a cast type. A block in a condition is an operand when no operand
    /// or open range precedes it. The `for` of an impl header or a
    /// `for<'a>` bound starts no condition.
    fn attributed_end(&self, start: usize) -> Option<usize> {
        let tokens = &self.tokens;
        let mut at = start;
        // Inside the condition of an `if`, `while`, `match` or `for`.
        let mut condition = false;
        // An `impl` header, whose `for` names the type, not a loop.
        let mut impl_header = false;

        let field = self.field_context(start);
        let mut expression = field == Some(FieldContext::Expression);
        let initializer = tokens
            .get(start)
            .is_some_and(|t| matches!(self.text(*t), "let" | "const" | "static"));
        while let Some(&token) = tokens.get(at) {
            match token.kind {
                Kind::Close => break,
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
                    if self.is(token, "{") && !continued {
                        return Some(close);
                    }
                }
                _ if matches!(self.text(token), ";" | ",") => return Some(at),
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
                        && (field == Some(FieldContext::Type)
                            || previous.is_some_and(|t| t.end == token.start));
                    let end = if turbofish || type_arguments {
                        self.past_angles(at)
                    } else {
                        self.qualified_path_end(at)
                    };
                    at = end.unwrap_or(at + 1);
                }
                _ => {
                    if self.is(token, "=>") {
                        expression = true;
                        condition = false;
                    } else if initializer && self.is(token, "=") {
                        expression = true;
                    }
                    impl_header |= self.is(token, "impl");
                    let looping = self.is(token, "for")
                        && !impl_header
                        && !tokens.get(at + 1).is_some_and(|t| self.is(*t, "<"));
                    condition |= looping || matches!(self.text(token), "if" | "while" | "match");
                    at += 1;
                }
            }
        }
        at.checked_sub(1).filter(|&end| end >= start)
    }

    /// The index past the `|` that closes closure parameters opened at
    /// `open`, or `None` when the enclosing bracket closes first, as after
    /// the leading `|` of a match arm.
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

    /// Whether the attribute `tokens` write, inside `#[..]`, is a `cfg` that
    /// holds only when `test` does.
    fn is_cfg_for_tests(&self, tokens: &[Token]) -> bool {
        match tokens {
            [cfg, open, predicate @ .., close] => {
                self.is(*cfg, "cfg")
                    && self.is(*open, "(")
                    && self.is(*close, ")")
                    && self.implies_test(predicate)
            }
            _ => false,
        }
    }

    /// Whether the `cfg` predicate `tokens` write holds only when `test`
    /// does: `test`, an `all` with such a predicate in it, an `any` of only
    /// such predicates. A `not` is taken to hold without `test`.
    fn implies_test(&self, tokens: &[Token]) -> bool {
        match tokens {
            [name] => self.is(*name, "test"),
            [operator, open, inner @ .., close] if self.is(*open, "(") && self.is(*close, ")") => {
                let predicates = self.predicates(inner);
                match self.text(*operator) {
                    "all" => predicates.iter().any(|p| self.implies_test(p)),
                    "any" => {
                        !predicates.is_empty() && predicates.iter().all(|p| self.implies_test(p))
                    }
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

    /// The text of each region `test_regions` finds.
    fn regions(text: &str) -> Vec<&str> {
        let source = Source::new(text.into());
        source
            .test_regions()
            .into_iter()
            .map(|region| {
                let start = source.offset(region.start).unwrap();
                let end = source.offset(region.end).unwrap();
                &text[start..end]
            })
            .collect()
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
        let text = "fn f() {\n    m!(#[cfg(test)] | a);\n    let g = |x| x;\n}\n";
        assert_eq!(regions(text), ["| a"]);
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
    fn any_not_and_attributes_of_other_items_do_not() {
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
