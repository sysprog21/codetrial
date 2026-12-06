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


# A git cat-file --batch reply for a blob: its object id, type and size.
BLOB_HEADER = re.compile(rb"[0-9a-f]+ blob ([0-9]+)\n")


def git(*args):
    return subprocess.check_output(["git", *args]).decode("utf-8", errors="replace")


class Blobs:
    """Blobs read through one `git cat-file --batch` instead of a process each."""

    def __init__(self):
        self.process = subprocess.Popen(
            ["git", "cat-file", "--batch"],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
        )

    def __enter__(self):
        return self

    def __exit__(self, failure, *exc):
        self.process.stdin.close()
        self.process.stdout.close()
        status = self.process.wait()
        # Every reply was read whole, but a git that failed may have answered
        # wrongly before it did.
        if status and failure is None:
            raise SystemExit(
                "scan-chunks: git cat-file --batch exited with {}".format(status)
            )

    def lines(self, rev, path):
        """Split on Git's LF boundaries, preserving lone CRs in the source."""
        name = "{}:{}".format(rev, path)
        # The batch reads one name a line and strips a CR before its LF, so a
        # path holding a newline or a carriage return asks alone.
        if "\n" in path or "\r" in path:
            blob = subprocess.check_output(["git", "cat-file", "blob", name])
        else:
            self.process.stdin.write(name.encode("utf-8", "surrogateescape") + b"\n")
            self.process.stdin.flush()
            # Not "<name> missing": a name can hold spaces, so a missing
            # "HEAD:x blob" also replies with three fields, the second blob.
            # An object id has none.
            header = BLOB_HEADER.fullmatch(self.process.stdout.readline())
            if not header:
                raise SystemExit("scan-chunks: not a blob: " + name)
            size = int(header.group(1))
            blob = self.process.stdout.read(size)
            # A git that stopped early leaves the blob short or undelimited.
            if len(blob) != size or self.process.stdout.read(1) != b"\n":
                raise SystemExit("scan-chunks: git cat-file cut short: " + name)
        text = blob.decode("utf-8", errors="replace")
        lines = text.replace("\r\n", "\n").split("\n")
        if lines[-1] == "":
            lines.pop()
        return lines


# What a / that opens a regex literal follows on its line: nothing, an
# operator or opening punctuation (not a postfix ++ or --), or a keyword.
# After a name, a number, a ) or a ] it usually divides. A control header's
# closing parenthesis is an exception because a new statement follows it.
REGEX_AFTER = re.compile(
    r"(?:^|[(,=:\[!&|?{};*%<>~^]|(?<!\+)\+|(?<!-)-"
    r"|(?<![\w$.])(?:return|typeof|instanceof|in|of|new|delete|void|throw"
    r"|case|do|else|yield|await))\s*$"
)
JS_LINE_END = re.compile(r"[\r\u2028\u2029]")
JS_WORD = re.compile(r"[\w$]+")
JS_CONTROLS = {"if", "while", "for", "switch", "catch", "with"}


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
    parens, control, statement, previous = [], None, False, None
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
                control, statement, previous = None, False, char
            elif char == "`":
                stack.append(None)
                control, statement, previous = None, False, char
            elif text.startswith("//", i):
                # JavaScript can end a comment before Git ends the line.
                end = JS_LINE_END.search(text, i + 2)
                if end is None:
                    break
                i = end.start()
            elif text.startswith("/*", i):
                comment = True
                i += 1
            elif char == "/" and (statement or REGEX_AFTER.search(text, 0, i)):
                i = regex_end(text, i) or i
                control, statement, previous = None, False, char
            elif not char.isspace():
                statement = False
                if char == "(":
                    parens.append(control is not None)
                elif char == ")" and parens:
                    statement = parens.pop()
                elif stack and char == "{":
                    stack[-1] += 1
                elif stack and char == "}":
                    if stack[-1]:
                        stack[-1] -= 1
                    else:
                        stack.pop()
                word = JS_WORD.match(text, i)
                token = word.group() if word else char
                if token != "await" or control != "for":
                    control = (
                        token
                        if token in JS_CONTROLS and previous not in (".", "#")
                        else None
                    )
                previous = token
                if word:
                    i = word.end() - 1
            i += 1
        if i == len(text):
            quote = None
    return result


RUST_CHAR = re.compile(r"'(?:\\(?:u\{[0-9A-Fa-f]+\}|x[0-9A-Fa-f]{2}|.)|[^\\'])'")
# What can change the state outside a literal: a comment, a quote, a char
# literal or lifetime, or a raw string's opening (group 1 holds its hashes).
RUST_TOKEN = re.compile(r'//|/\*|"|\'|(?<![A-Za-z0-9_])[bc]?r(#*)"')
RUST_COMMENT = re.compile(r"\*/|/\*")
RUST_QUOTE = re.compile(r'[\\"]')


def in_rust_literal(lines):
    """Whether each Rust line starts inside a string, a raw string or a block
    comment, so a column-zero `fn` there is text, not an item.

    Tracks "..." with its escapes, r"..." and r#"..."# (also br and cr),
    nested /* */ comments, and tells a char literal such as '"' from a
    lifetime.
    """
    quote, raw, depth, result = False, None, 0, []
    for text in lines:
        result.append(quote or raw is not None or depth > 0)
        i = 0
        # Each state jumps to the next text that can end it; what lies
        # between changes nothing.
        while i < len(text):
            if depth:
                found = RUST_COMMENT.search(text, i)
                if found is None:
                    break
                depth += 1 if found.group() == "/*" else -1
                i = found.end()
            elif raw is not None:
                end = text.find(raw, i)
                if end == -1:
                    break
                i, raw = end + len(raw), None
            elif quote:
                found = RUST_QUOTE.search(text, i)
                if found is None:
                    break
                if found.group() == "\\":
                    i = found.start() + 2
                else:
                    quote, i = False, found.end()
            else:
                found = RUST_TOKEN.search(text, i)
                if found is None or found.group() == "//":
                    break
                token, i = found.group(), found.end()
                if token == "/*":
                    depth = 1
                elif token == '"':
                    quote = True
                elif token == "'":
                    char = RUST_CHAR.match(text, found.start())
                    if char:
                        i = char.end()
                else:
                    raw = '"' + found.group(1)
    return result


PY_TOKEN = re.compile(r"#|\"\"\"|'''|\"|'")
# Inside a string, what can end it: an escape or its closing quote.
PY_CLOSE = {
    quote: re.compile(r"\\|" + re.escape(quote)) for quote in ('"""', "'''", '"', "'")
}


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
            # Reaching the end of the line with nothing found leaves i at
            # its length, which ends an ordinary string.
            found = (PY_CLOSE[quote] if quote else PY_TOKEN).search(text, i)
            if found is None:
                i = len(text)
            elif found.group() == "\\":
                i = found.start() + 2
            elif quote:
                quote, i = None, found.end()
            elif found.group() == "#":
                end = text.find("\r", found.end())
                if end == -1:
                    break
                i = end + 1
            else:
                quote, i = found.group(), found.end()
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


# A multi-line lead: the brackets it opens and closes, what ignores them, and
# how its first line starts.
RUST_STRING = re.compile(r'"(?:\\.|[^"\\])*"')
RUST_ATTRIBUTE = ("[", "]", RUST_STRING, re.compile(r"\s*#!?\["))
PY_DECORATOR = ("([{", ")]}", PY_STRING, re.compile("@"))


def lead_start(lines, last, lead):
    """The index of the line opening a `lead` (a Rust attribute or a Python
    decorator) whose brackets close on lines[last], or None."""
    opens, closes, ignored, first = lead
    depth = 0
    for index in range(last, -1, -1):
        text = lines[index]
        if not text.strip():
            return None
        if ignored:
            text = ignored.sub("", text)
        depth += sum(text.count(c) for c in closes)
        depth -= sum(text.count(c) for c in opens)
        if depth <= 0:
            return index if first.match(text) else None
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
C_LEADS = re.compile(r"\s*(//|#\[|@)")
C_BLOCK_COMMENT = re.compile(r"\s*/\*")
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
    c_style = leads is C_LEADS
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
        # Comments and attributes belong to the item they precede.
        while begin > 1:
            prior = begin - 2
            previous = lines[prior]
            if c_style and previous.rstrip().endswith("*/"):
                opened = prior
                while opened > 0 and quoted[opened]:
                    opened -= 1
                if C_BLOCK_COMMENT.match(lines[opened]):
                    begin = opened + 1
                    continue
            if not quoted[prior] and leads.match(previous):
                begin -= 1
                continue
            # The closing line of an attribute or decorator that spans
            # several lines.
            opened = None
            if rust and previous.rstrip().endswith("]"):
                opened = lead_start(lines, begin - 2, RUST_ATTRIBUTE)
            elif lang == "python" and previous.rstrip().endswith((")", "]", "}")):
                opened = lead_start(lines, begin - 2, PY_DECORATOR)
            if opened is None or quoted[opened]:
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
    with Blobs() as blobs:
        report = scan(parser, args, rev, blobs)
    if report is None:
        return 2
    print(json.dumps(report, indent=2))
    return 0


def scan(parser, args, rev, blobs):
    """The report, or None when a PATH matches no source file."""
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
                lines = blobs.lines(rev, name)
            lang = language(name, lines[0] if lines else "")
            if lang:
                sources.append((name, lang, lines))
        if not sources:
            print("scan-chunks: no source file under " + target, file=sys.stderr)
            return None
        for name, lang, lines in sources:
            # Overlapping PATHs (src src/web) name a file once.
            if name in seen:
                continue
            seen.add(name)
            if lines is None:
                lines = blobs.lines(rev, name)
            found = items(lines, lang)
            report["files"].append(
                {
                    "path": name,
                    "lines": len(lines),
                    "items": found,
                    "chunks": chunks(name, found, len(lines), args.lines),
                }
            )
    return report


if __name__ == "__main__":
    sys.exit(main())
