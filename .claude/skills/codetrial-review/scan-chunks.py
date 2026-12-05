#!/usr/bin/env python3
"""Split tracked source files into review chunks along top-level items.

Usage: scan-chunks.py [--rev REV] [--lines N] PATH...

A scan reviews code no diff touched, so it needs units a reviewer can hold:
whole top-level items packed in file order into chunks of about N lines
(default 400). An item longer than N stays whole. An item starts at column
zero, outside any string, comment or here-document, and takes the comments,
attributes and decorators right above it:

  Rust (.rs): fn, impl, mod, struct, enum, trait, type, static, const,
    macro_rules!
  JavaScript (.js, .cjs, .mjs): function, class, const, let, var
  Python (.py): def, async def, class
  Shell (.sh, .bash, or no extension and a sh, bash or dash shebang):
    name() {, name () {, function name {, function name() {

Lines between items, such as module-level statements, stay with the item
above them. Files are the files of those types tracked under each PATH at
REV (default HEAD), minus web/vendor/, tests/ and target/. Prints one JSON
object:
{"rev", "files": [{"path", "lines", "items": [{"name", "start", "end"}],
"chunks": [{"id", "start", "end", "items": [names]}]}]}. Line numbers are
one-based and inclusive. Exits 0, or 2 when a PATH matches no source file.
Runs on Python 3.8 and later.
"""

import argparse
import json
import posixpath
import re
import subprocess
import sys

SKIP = ("web/vendor/", "tests/", "target/")
RUST_ITEM = re.compile(
    r"^(?:pub(?:\([^)]*\))?\s+)?(?:async\s+|const\s+|unsafe\s+|extern\s+\"[^\"]*\"\s+)*"
    r"((?:fn|impl|mod|struct|enum|trait|type|static|const)\b|macro_rules!)\s*"
    r"(?:<[^>{]*>\s*)?([A-Za-z_][A-Za-z0-9_]*)?"
)
# A declaration may destructure ({ a, b } or [a, b], named by its pattern on
# the line) or, after export default, name nothing.
JS_ITEM = re.compile(
    r"^(?:export\s+(?:default\s+)?)?(?:async\s+)?"
    r"(function\*?|class|const|let|var)(?![A-Za-z0-9_$])\s*"
    r"(?!extends(?![A-Za-z0-9_$]))([A-Za-z_$][A-Za-z0-9_$]*|\{[^}]*\}?|\[[^\]]*\]?)?"
)
JS_TYPES = (".js", ".cjs", ".mjs")
PY_ITEM = re.compile(r"^(?:async\s+)?(def|class)\s+([A-Za-z_][A-Za-z0-9_]*)")
# `function name`, with or without (), or `name()`; bash allows - : . in a
# function name.
SH_ITEM = re.compile(
    r"^(?:(function)\s+([A-Za-z_][\w:.-]*)\s*(?:\(\s*\))?"
    r"|([A-Za-z_][\w:.-]*)\s*\(\s*\))"
)
# env may take options (-S, -i) before the interpreter.
SHEBANG = re.compile(
    r"#!\s*(?:/usr/bin/env\s+(?:-\S*\s+)*)?(?:\S*/)?(?:sh|bash|dash)(?:\s.*)?$"
)


def git(*args):
    return subprocess.check_output(["git", *args]).decode("utf-8", errors="replace")


def blob_lines(rev, path):
    """Split on Git's LF boundaries, preserving lone CRs in the source."""
    blob = git("cat-file", "blob", "{}:{}".format(rev, path))
    lines = blob.replace("\r\n", "\n").split("\n")
    if lines[-1] == "":
        lines.pop()
    return lines


# What a / that opens a regex literal follows on its line: nothing, an
# operator or opening punctuation (not a postfix ++ or --), or a keyword.
# After a name, a number, a ) or a ] it divides.
REGEX_AFTER = re.compile(
    r"(?:^|[(,=:\[!&|?{};*%<>~^]|(?<!\+)\+|(?<!-)-"
    r"|(?<![\w$.])(?:return|typeof|instanceof|in|of|new|delete|void|throw"
    r"|case|do|else|yield|await))\s*$"
)
JS_LINE_END = re.compile(r"[\r\u2028\u2029]")


def regex_end(text, start):
    """The index of the / closing a regex literal opened at text[start], or
    None when the line holds none, so the / was a division after all."""
    i, in_class = start + 1, False
    while i < len(text):
        char = text[i]
        if char == "\\":
            i += 2
            continue
        if char == "[":
            in_class = True
        elif char == "]":
            in_class = False
        elif char == "/" and not in_class:
            return i
        i += 1
    return None


def in_template(lines):
    """Whether each JavaScript line starts inside a template literal, one of its
    `${...}` expressions, or a block comment.

    Tracks backticks outside strings, comments and regex literals, and a
    stack of open templates and interpolations, so a template nested in
    `${...}` closes only itself and the braces of an object inside `${...}`
    do not end it.
    """
    # Each entry is None for an open template, or the depth of braces opened
    # inside an interpolation.
    stack, comment, quote, result = [], False, None, []
    for text in lines:
        result.append(bool(stack) or comment or quote is not None)
        i = 0
        while i < len(text):
            char = text[i]
            if comment:
                if text.startswith("*/", i):
                    comment = False
                    i += 1
            elif char == "\\":
                i += 2
                continue
            elif stack and stack[-1] is None:
                if char == "`":
                    stack.pop()
                elif text.startswith("${", i):
                    stack.append(0)
                    i += 1
            elif quote:
                if char == quote:
                    quote = None
            elif char in "'\"":
                quote = char
            elif char == "`":
                stack.append(None)
            elif text.startswith("//", i):
                # JavaScript can end a comment before Git ends the line.
                end = JS_LINE_END.search(text, i + 2)
                if end is None:
                    break
                i = end.start()
            elif text.startswith("/*", i):
                comment = True
                i += 1
            elif char == "/" and REGEX_AFTER.search(text, 0, i):
                i = regex_end(text, i) or i
            elif stack and char == "{":
                stack[-1] += 1
            elif stack and char == "}":
                if stack[-1]:
                    stack[-1] -= 1
                else:
                    stack.pop()
            i += 1
        if i == len(text):
            quote = None
    return result


RUST_CHAR = re.compile(r"'(?:\\(?:u\{[0-9A-Fa-f]+\}|x[0-9A-Fa-f]{2}|.)|[^\\'])'")
RUST_RAW = re.compile(r'(?<![A-Za-z0-9_])b?r(#*)"')


def in_rust_literal(lines):
    """Whether each Rust line starts inside a string, a raw string or a block
    comment, so a column-zero `fn` there is text, not an item.

    Tracks "..." with its escapes, r"..." and r#"..."# (with a b prefix too),
    nested /* */ comments, and tells a char literal such as '"' from a
    lifetime.
    """
    quote, raw, depth, result = False, None, 0, []
    for text in lines:
        result.append(quote or raw is not None or depth > 0)
        i = 0
        while i < len(text):
            if depth:
                if text.startswith("*/", i):
                    depth -= 1
                    i += 2
                elif text.startswith("/*", i):
                    depth += 1
                    i += 2
                else:
                    i += 1
            elif raw is not None:
                if text.startswith(raw, i):
                    i += len(raw)
                    raw = None
                else:
                    i += 1
            elif quote:
                if text[i] == "\\":
                    i += 2
                    continue
                quote = text[i] != '"'
                i += 1
            elif text.startswith("//", i):
                break
            elif text.startswith("/*", i):
                depth = 1
                i += 2
            elif text[i] == '"':
                quote = True
                i += 1
            elif text[i] == "'":
                char = RUST_CHAR.match(text, i)
                i = char.end() if char else i + 1
            else:
                opened = RUST_RAW.match(text, i)
                if opened:
                    raw = '"' + opened.group(1)
                    i = opened.end()
                else:
                    i += 1
    return result


PY_QUOTE = re.compile(r"\"\"\"|'''|\"|'")


def in_python_literal(lines):
    """Whether each Python line starts inside a string, so a column-zero
    `def` inside a docstring or a continued literal is text, not an item.

    Tracks strings of either quote, triple or not (an r, b, f or u prefix
    does not change where they end), and comments, so a quote in them opens
    nothing. An ordinary string ends with its line unless a backslash
    continues it.
    """
    quote, result = None, []
    for text in lines:
        result.append(quote is not None)
        i = 0
        while i < len(text):
            if quote:
                if text[i] == "\\":
                    i += 2
                elif text.startswith(quote, i):
                    i += len(quote)
                    quote = None
                else:
                    i += 1
                continue
            if text[i] == "#":
                end = text.find("\r", i + 1)
                if end == -1:
                    break
                i = end + 1
                continue
            opened = PY_QUOTE.match(text, i)
            if not opened:
                i += 1
            else:
                quote = opened.group()
                i = opened.end()
        if quote and len(quote) == 1 and i == len(text):
            quote = None
    return result


# The delimiter is one shell word: quoted parts, escapes and any other
# character up to a blank or a metacharacter.
HEREDOC = re.compile(r"<<(-?)[ \t]*((?:'[^']*'|\"[^\"]*\"|\\.|[^\s;&|<>()'\"\\])+)")
UNQUOTE = re.compile(r"'([^']*)'|\"([^\"]*)\"|\\(.)")


def in_shell_literal(lines):
    """Whether each shell line starts inside a here-document or a quoted
    string, so a column-zero `name() {` there is text, not an item.

    A here-document opened by <<WORD, <<'WORD' or <<"WORD" ends at the line
    that is WORD with its quotes removed; after <<- leading tabs are dropped
    first. Several opened on one line follow one another. A # at the start of
    a word begins a comment, so a quote or << in it opens nothing. Inside
    ((...)), << is a shift.
    """
    quote, arithmetic_depth, pending, result = None, 0, [], []
    for text in lines:
        if pending:
            result.append(True)
            strip, word = pending[0]
            if (text.lstrip("\t") if strip else text) == word:
                pending.pop(0)
            continue
        result.append(quote is not None or arithmetic_depth > 0)
        i = 0
        while i < len(text):
            char = text[i]
            if quote == "'":
                if char == "'":
                    quote = None
            elif char == "\\":
                i += 1
            elif quote:
                if char == '"':
                    quote = None
            elif char in "'\"":
                quote = char
            elif char == "#" and (i == 0 or text[i - 1] in " \t;&|("):
                break
            elif arithmetic_depth:
                arithmetic_depth += (char == "(") - (char == ")")
            elif text.startswith("((", i):
                arithmetic_depth = 2
                i += 1
            elif text.startswith("<<<", i):
                i += 2
            elif text.startswith("<<", i):
                opened = HEREDOC.match(text, i)
                if opened:
                    word = UNQUOTE.sub(
                        lambda m: next(g for g in m.groups() if g is not None),
                        opened.group(2),
                    )
                    pending.append((opened.group(1) == "-", word))
                    i = opened.end() - 1
            i += 1
    return result


PY_STRING = re.compile(r"\"(?:\\.|[^\"\\])*\"|'(?:\\.|[^'\\])*'")


def decorator_start(lines, last):
    """The index of the `@` line opening a Python decorator whose arguments
    close on lines[last], or None."""
    depth = 0
    for index in range(last, -1, -1):
        text = lines[index]
        if not text.strip():
            return None
        text = PY_STRING.sub("", text)
        depth += sum(text.count(c) for c in ")]}")
        depth -= sum(text.count(c) for c in "([{")
        if depth <= 0:
            return index if text.startswith("@") else None
    return None


def attribute_start(lines, last):
    """The index of the `#[` line opening a multi-line attribute that closes on
    lines[last], or None."""
    depth = 0
    for index in range(last, -1, -1):
        text = lines[index]
        if not text.strip():
            return None
        depth += text.count("]") - text.count("[")
        if depth <= 0:
            return index if re.match(r"\s*#!?\[", text) else None
    return None


def language(path, first):
    """The chunker for `path`, whose first line is `first`, or None."""
    if path.endswith(".rs"):
        return "rust"
    if path.endswith(JS_TYPES):
        return "js"
    if path.endswith(".py"):
        return "python"
    if path.endswith((".sh", ".bash")):
        return "shell"
    if not posixpath.splitext(path)[1] and SHEBANG.match(first):
        return "shell"
    return None


# What finds an item, what tells the lines inside a literal, and which lines
# right above an item belong to it.
C_LEADS = re.compile(r"\s*(///|//!|#\[|/\*\*|\*|@)")
LANGUAGES = {
    "rust": (RUST_ITEM, in_rust_literal, C_LEADS),
    "js": (JS_ITEM, in_template, C_LEADS),
    "python": (PY_ITEM, in_python_literal, re.compile("[#@]")),
    "shell": (SH_ITEM, in_shell_literal, re.compile("#")),
}


def starts(lines, lang):
    """(line, name) of each top-level item, with its leading attributes and docs."""
    rust = lang == "rust"
    pattern, tracker, leads = LANGUAGES[lang]
    quoted = tracker(lines)
    found = []
    for number, text in enumerate(lines, 1):
        if not text or text[0] in " \t}" or quoted[number - 1]:
            continue
        match = pattern.match(text)
        if not match:
            continue
        if lang == "shell":
            kind, name = "function", match.group(2) or match.group(3)
        else:
            kind, name = match.group(1), match.group(2) or ""
        if rust and kind == "impl":
            # `impl<T> Trait for Type`: name the type the block is for.
            target = re.search(r"\bfor\s+([A-Za-z_][A-Za-z0-9_:]*)", text)
            plain = re.match(r"impl(?:<[^>{]*>)?\s+([A-Za-z_][A-Za-z0-9_:]*)", text)
            name = (target or plain).group(1) if (target or plain) else ""
        begin = number
        # Doc comments and attributes belong to the item they precede.
        while begin > 1:
            previous = lines[begin - 2]
            if leads.match(previous):
                begin -= 1
                continue
            # The closing line of an attribute or decorator that spans
            # several lines.
            opened = None
            if rust and previous.rstrip().endswith("]"):
                opened = attribute_start(lines, begin - 2)
            elif lang == "python" and previous.rstrip().endswith((")", "]", "}")):
                opened = decorator_start(lines, begin - 2)
            if opened is None:
                break
            begin = opened + 1
        found.append((begin, "{} {}".format(kind, name).strip()))
    return found


def items(lines, lang):
    marks = starts(lines, lang)
    result = []
    for index, (begin, name) in enumerate(marks):
        end = marks[index + 1][0] - 1 if index + 1 < len(marks) else len(lines)
        while end > begin and not lines[end - 1].strip():
            end -= 1
        result.append({"name": name, "start": begin, "end": end})
    return result


def chunks(path, found, total, size):
    """Pack whole items into chunks of about `size` lines."""
    if total == 0:
        return []
    result, current = [], None
    start = 1
    for item in found:
        if current and item["end"] - current["start"] + 1 > size:
            result.append(current)
            current = None
        if current is None:
            current = {"start": start, "end": item["end"], "items": []}
        current["end"] = item["end"]
        current["items"].append(item["name"])
        start = item["end"] + 1
    if current is None:
        current = {"start": 1, "end": total, "items": []}
    current["end"] = total
    result.append(current)
    for index, chunk in enumerate(result, 1):
        chunk["id"] = "{}#{}".format(path, index)
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--rev", default="HEAD")
    parser.add_argument("--lines", type=int, default=400)
    parser.add_argument("paths", nargs="+")
    args = parser.parse_args()
    if args.lines < 50:
        parser.error("--lines must be at least 50")
    rev = git("rev-parse", "--verify", args.rev + "^{commit}").strip()
    report = {"rev": rev, "files": []}
    seen = set()
    for target in args.paths:
        if (
            target.startswith("-")
            or target.startswith("/")
            or ".." in target.split("/")
        ):
            parser.error("expected a repository-relative path: " + target)
        sources = []
        for name in git("ls-tree", "-r", "-z", "--name-only", rev, "--", target).split(
            "\0"
        ):
            if not name or name.startswith(SKIP):
                continue
            lines = None
            # A file with no extension is a shell script by its shebang.
            if not posixpath.splitext(name)[1]:
                lines = blob_lines(rev, name)
            lang = language(name, lines[0] if lines else "")
            if lang:
                sources.append((name, lang, lines))
        if not sources:
            print("scan-chunks: no source file under " + target, file=sys.stderr)
            return 2
        for name, lang, lines in sources:
            # Overlapping PATHs (src src/web) name a file once.
            if name in seen:
                continue
            seen.add(name)
            if lines is None:
                lines = blob_lines(rev, name)
            found = items(lines, lang)
            report["files"].append(
                {
                    "path": name,
                    "lines": len(lines),
                    "items": found,
                    "chunks": chunks(name, found, len(lines), args.lines),
                }
            )
    print(json.dumps(report, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
