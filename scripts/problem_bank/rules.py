"""The rules a scenario variant must pass before anything is generated from it."""

from __future__ import annotations

import ast
import contextlib
import functools
import io
import json
import re
import tokenize
from itertools import product, zip_longest

from .bank import (
    GUIDE_SOURCE,
    ROOT,
    VARIANT_KEYS,
    compact,
    is_imported,
    named,
    read_json,
    repeated,
)
from .task_structure import judge_options


def case_input(judge: dict, case: dict) -> str:
    """A judge case written the way an example on the page writes its input."""
    if judge["kind"] == "class":
        operations, arguments = case["input"]
        return f"{compact(operations)}\n{compact(arguments)}"
    return ", ".join(
        f"{name} = {compact(value)}"
        for name, value in zip(judge["paramNames"], case["input"])
    )


def input_values(text: str) -> tuple:
    """The numbers and quoted strings an example input holds, in order.

    Names are dropped, parameters and operations alike, and numbers compare by
    value, so two spellings of the same input agree.
    """
    values = []
    # `null` is a value too: a tree written level by level with its gaps, and
    # dropping them makes two different trees read the same.
    for quoted, number, literal in re.findall(
        r'"((?:[^"\\]|\\.)*)"|(-?\d+(?:\.\d+)?)|\b(null|true|false)\b', text
    ):
        values.append(float(number) if number else literal or quoted)
    return tuple(values)


def ascii_only(text: str) -> str:
    """Non-ASCII-alphanumeric characters as spaces, the way the server reads them.

    Tested before lowercasing, not after: `"İ".lower()` is an ASCII `i` and a
    combining mark, so filtering the lowercased text keeps a letter the server
    never sees. `is_ascii_alphanumeric` in src/agent/report.rs runs on the
    original character and treats everything else as a word boundary.
    """
    return "".join(
        character if character.isascii() and character.isalnum() else " "
        for character in text
    )


def camel_words(text: str) -> str:
    """Letters and digits only, lowercased: `coinChange` and "Coin Change" agree."""
    return ascii_only(text).replace(" ", "").lower()


def spelled_words(text: str) -> list[str]:
    """Lowercase words, with identifiers split where their case changes, so
    `minStackCreate` reads as min, stack, create and `LRUCache` as lru, cache.

    `ascii_only` first, so a non-ASCII letter separates words here exactly as
    it does on the server rather than lowercasing into one.
    """
    text = ascii_only(text)
    text = re.sub(r"([A-Z]+)([A-Z][a-z])", r"\1 \2", text)
    text = re.sub(r"([a-z0-9])([A-Z])", r"\1 \2", text)
    return re.findall(r"[a-z0-9]+", text.lower())


def names_source(title: str, text: str) -> bool:
    """Whether text gives away the published problem it was written from.

    One rule, and `tests/common/words.rs` applies the same one to the prompts
    and to what the interviewer says. A title that is a single ordinary word,
    "Candy" or "Triangle", is also a word a scenario uses, so it is not held
    against anything. Any other title counts when a run of consecutive words
    spells it with the spaces gone, identifiers split at their case changes:
    "LRUCache", "minStackCreate", "lru cache" and "3 Sum" all name their
    problems, and "those 3 sums" does not. Parameter names are not exempt: a
    brief that says "merge intervals" names the problem whatever the parameter
    is called.
    """
    # `isascii` as well as `isalpha`, because the server spells this exemption
    # with `is_ascii_alphabetic`. Without it an accented single-word title
    # would be exempt here and refused there, which is the generator and the
    # server disagreeing about the same rule.
    exempt = len(spelled_words(title)) == 1 and title.isascii() and title.isalpha()
    return not exempt and spells(title, text)


def spells(name: str, text: str) -> bool:
    """Whether a run of consecutive words in text joins into name."""
    target = camel_words(name)
    words = spelled_words(text)
    for start in range(len(words)):
        joined = ""
        for index in range(start, len(words)):
            joined += words[index]
            if joined == target:
                return True
            if len(joined) >= len(target):
                break
    return False


# How much of a published example is recognisable on its own: this many values,
# or one string this long. Both the published-case check and the prose check
# read these, so the two agree on what counts. Tuned against the bank rather
# than derived: three values collide with ordinary illustrations such as "2, 3
# and 4", and four-letter words such as "must" are prose. The tests pin each
# boundary, so moving one is a decision the diff shows.
RECOGNISABLE_VALUES = 4
RECOGNISABLE_CHARS = 5
# Prose may reorder a quoted input only once it holds this many distinct values,
# and with fewer it must run this long in the published order: a board of 0s
# and 1s is spelled by any sentence about 0s and 1s.
REORDERED_DISTINCT_VALUES = 3
ORDERED_RUN_VALUES = 5


@functools.cache
def spoken_numbers(text: str) -> tuple:
    return tuple(value for value in input_values(text) if isinstance(value, float))


def example_arguments(text: str) -> list[tuple]:
    """The values of each argument a published example names, one tuple apiece.

    `head = [1,2,3,4,5], k = 2` gives (1, 2, 3, 4, 5) and (2,). Only an argument
    long enough to be recognised on its own counts: four values or more, or one
    string of five characters or more. The published tree with another k, or the
    published sentence with another word list, is still the published example.
    """
    parts, depth, quoted, start = [], 0, False, 0
    for at, character in enumerate(text):
        # A quote is escaped only behind an odd run of backslashes.
        if character == '"' and (at - len(text[:at].rstrip("\\"))) % 2 == 0:
            quoted = not quoted
        elif quoted:
            continue
        elif character in "[{(":
            depth += 1
        elif character in "]})":
            depth -= 1
        elif character == "," and depth == 0:
            parts.append(text[start:at])
            start = at + 1
    parts.append(text[start:])
    arguments = [input_values(part.split("=", 1)[-1]) for part in parts]
    return [
        values
        for values in arguments
        if len(values) >= RECOGNISABLE_VALUES
        or (
            len(values) == 1
            and isinstance(values[0], str)
            and len(values[0]) >= RECOGNISABLE_CHARS
        )
    ]


def quotes_example(example: tuple, text: str) -> bool:
    """Whether prose repeats a published example's input.

    A hint that walks "3, 0, 6, 1, 5" or lines up "paper and title" hands the
    candidate the published example the page no longer shows. It takes four
    numbers or more holding three distinct values, in any order, since "[1, 6],
    [2, 8], [7, 12] and [10, 16]" is the same input sorted; with fewer distinct
    values only five or more in the published order count, so an output of 0s
    and 1s is not taken for a published board. A string counts from five
    characters, and only as a whole word.
    """
    numbers = tuple(value for value in example if isinstance(value, float))
    if len(numbers) >= RECOGNISABLE_VALUES:
        spoken = spoken_numbers(text)
        distinct = len(set(numbers)) >= REORDERED_DISTINCT_VALUES
        for at in range(len(spoken) - len(numbers) + 1):
            window = spoken[at : at + len(numbers)]
            if (
                window == numbers and (distinct or len(numbers) >= ORDERED_RUN_VALUES)
            ) or (distinct and sorted(window) == sorted(numbers)):
                return True
    return any(
        isinstance(value, str)
        and len(value) >= RECOGNISABLE_CHARS
        and re.search(rf"(?<![\w-]){re.escape(value)}(?![\w-])", text)
        for value in example
    )


def sized(problem_id: str, where: str, value: object, low: int, high: int) -> list:
    if not isinstance(value, list) or not low <= len(value) <= high:
        raise RuntimeError(f"{problem_id}: {where} must hold {low}..{high} entries")
    return value


def spoken_text(problem_id: str, where: str, value: object) -> str:
    """One string of variant prose, held to what both of its readers accept.

    ASCII because the same text is compiled into Rust, where the source stays
    ASCII, and spoken by the interviewer, where a backtick is read aloud.
    """
    if not named(value) or value != value.strip():
        raise RuntimeError(f"{problem_id}: {where} must be non-empty, unpadded text")
    if not value.isascii() or not value.isprintable() or "`" in value:
        raise RuntimeError(
            f"{problem_id}: {where} must be printable ASCII with no backticks"
        )
    return value


def text_list(
    problem_id: str, where: str, value: object, low: int, high: int
) -> list[str]:
    return [
        spoken_text(problem_id, f"{where}[{at}]", item)
        for at, item in enumerate(sized(problem_id, where, value, low, high))
    ]


# Printed beside OK or FAIL in the results panel, so a label saying where a
# case came from, or which approach it defeats, is read by the candidate the
# moment they press Run.
REVEALING_LABEL = re.compile(
    r"leetcode|sample|\bexample|greedy|dynamic|\bheap|pointer|binary search|prefix sum|\bxor\b",
    re.IGNORECASE,
)


def check_labels(problem_id: str, judge: dict) -> None:
    """The labels as they ship, against the judge's published names.

    Checked after renames, so a rename cannot make two labels the same or turn
    one into a word that gives the case away.
    """
    # Two cases under one label are one row twice in the results panel, and a
    # report cannot say which of them failed.
    labels = [case["label"] for case in judge["cases"]]
    if duplicates := repeated(labels):
        raise RuntimeError(f"{problem_id}: case labels repeat: {duplicates}")
    # The published entry point is refused rather than renamed: it is often a
    # plain verb, "rotate by three", and the new name would not read as one.
    published = [name for name in (judge.get("entry"), judge.get("className")) if name]
    for label in labels:
        if REVEALING_LABEL.search(label) or any(
            spells(name, label) for name in published
        ):
            raise RuntimeError(f"{problem_id}: case label {label!r} gives it away")


# By the codec the runners build an argument with (`argTypes`,
# `constructorArgTypes`) or the type a judge declares (`paramTypes`). A
# `randomList` holds one `[val, random]` pair per node, and a `graphNode` one
# list of neighbors. The bare type `Node` is left out: it names a tree, a list
# or a graph node, which count differently, so only `boundary_value`, which asks
# whether an input is small, accepts it.
TREE_TYPES = {"binarytree", "nexttree", "treenode"}
LIST_TYPES = {"linkedlist", "listnode", "randomlist"}
GRAPH_TYPES = {"graphnode"}


def boundary_value(value: object, type_name: str) -> bool:
    """Whether a value is small at the domain its declared type admits.

    An empty list or zero element is a boundary for a numeric array; zero and
    one cover inclusive and positive numeric lower bounds. The types are the
    judge contract, so this predicate reads them instead of treating one JSON
    shape as a boundary everywhere.
    """
    if type_name == "character[][]":
        return isinstance(value, list) and (
            len(value) <= 2
            or all(
                isinstance(row, list) and all(cell == "." for cell in row)
                for row in value
            )
        )
    if type_name.endswith("[][]"):
        return isinstance(value, list) and (
            len(value) <= 2
            or any(isinstance(row, list) and len(row) <= 2 for row in value)
        )
    if type_name in {"integer[]", "number[]", "double[]"}:
        return isinstance(value, list) and (len(value) <= 1 or 0 in value)
    if type_name.endswith("[]") or type_name.startswith("list<"):
        return isinstance(value, list) and len(value) <= 1
    if type_name in {"integer", "number", "double"}:
        return value in {0, 1}
    if type_name in {"string", "character"}:
        return isinstance(value, str) and len(value) <= 1
    if type_name.lower() in TREE_TYPES | LIST_TYPES | {"tree", "node"}:
        return value is None or (isinstance(value, list) and len(value) <= 2)
    return False


def has_boundary_case(judge: dict) -> bool:
    """Whether one case reaches a boundary valid for this judge's domain."""
    if judge["kind"] == "class":
        constructor_types = judge.get("constructorArgTypes", [])
        for case in judge["cases"]:
            operations, arguments = case["input"]
            if not operations or not arguments:
                continue
            constructor = arguments[0]
            if any(
                boundary_value(value, type_name)
                for value, type_name in zip(constructor, constructor_types)
            ):
                return True
            # Zero-argument constructors have no value to inspect. Their first
            # method call still needs an actual small or empty value, rather
            # than treating a constructor-plus-one-method sequence as proof.
            if not constructor_types and any(
                class_boundary_value(value) for args in arguments for value in args
            ):
                return True
        return False
    return any(
        any(
            boundary_value(value, type_name)
            for value, type_name in zip(case["input"], judge["paramTypes"])
        )
        for case in judge["cases"]
    )


def class_boundary_value(value: object) -> bool:
    """Whether an untyped class-operation argument carries a boundary value."""
    if (
        value is None
        or value == 0
        or value == 1
        or (isinstance(value, str) and len(value) <= 1)
    ):
        return True
    return isinstance(value, list) and (
        not value or any(class_boundary_value(item) for item in value)
    )


def check_judge_case_coverage(problem_id: str, judge: dict) -> None:
    """Every judge needs five cases and one domain-valid boundary case."""
    if len(judge["cases"]) < 5:
        raise RuntimeError(f"{problem_id}: judge needs at least five cases")
    if not has_boundary_case(judge):
        raise RuntimeError(f"{problem_id}: judge needs a boundary case")


# A constraint that is nothing but a lower bound on parameters, on their
# lengths, on the node count or on each list's length, with any upper bounds
# after it, written as the bank writes them: "1 <= n <= 8", "-2^31 <= n",
# "-3 * 10^4 <= x <= 3 * 10^4", "1 <= haystack.length, needle.length <= 10^4",
# "1 <= number of nodes <= 10^5", "1 <= list length <= 100". An element may
# stand beside a name, as in "-10^4 <= nums[i], target <= 10^4", and is not read.
NUMBER = r"-?\d+(?:\^\d+)?(?: \* \d+(?:\^\d+)?)?"
SUBJECT = r"[A-Za-z_]\w*(?:\.length)?"
# Only elements may come before the first name, so a list matches in one way.
ELEMENT = r"[A-Za-z_]\w*(?:\[\w+\])+(?:\.length)?"
# A sum or an equality of names is one subject: `m + n`, `a.length == b.length`.
COMBINED = rf"{SUBJECT}(?: (?:\+|==) {SUBJECT})+"
SUBJECTS = (
    rf"(?:{ELEMENT}, )*{SUBJECT}(?:, (?:{SUBJECT}|{ELEMENT}))*"
    rf"|{COMBINED}|number of nodes|list length"
)
# A name a constraint defines as a length: `n == matrix.length == matrix[i].length`.
LENGTH = r"[A-Za-z_]\w*(?:\[i\])?\.length"
LOWER_BOUND = re.compile(
    rf"{NUMBER} <= (?:{SUBJECTS})(?: <=? (?:{NUMBER}(?: - \d+)?|{SUBJECTS}))*"
)


def bound_value(text: str) -> int:
    """The integer a bound such as `-3 * 10^4` or `-2^31` writes."""
    sign = -1 if text.startswith("-") else 1
    value = 1
    for factor in text.removeprefix("-").split(" * "):
        base, _, power = factor.partition("^")
        value *= int(base) ** int(power or 1)
    return sign * value


def tree_size(values: list | None) -> int:
    """The nodes the runners build from a level-order array.

    A value whose parent is null is never read, so `[1, null, null, 2]` is a
    single node and `[null, 1]` none.
    """
    if not values or values[0] is None:
        return 0
    size = parents = 1
    index = 1
    while parents and index < len(values):
        children = sum(
            value is not None for value in values[index : index + 2 * parents]
        )
        index += 2 * parents
        size += children
        parents = children
    return size


def bound_size(subject: str, kind: str, value: object) -> object:
    """What a lower bound on `subject` is compared with for one argument.

    A package gives no type to a case's values, so one may have the wrong
    shape, such as "3" for an integer or an object for a list, whose own
    length says nothing. Those raise `TypeError`.
    """
    if subject in ("number of nodes", "list length"):
        shapes = (list,)
    elif subject.endswith("[i].length"):
        # A row's length: the shortest one decides whether any is too short.
        if value is None:
            return 0
        if not isinstance(value, list):
            raise TypeError(f"expected list, not {type(value).__name__}")
        return min((bound_size("row.length", "", row) for row in value), default=0)
    elif not subject.endswith(".length"):
        if value is not None and type(value) not in (int, float):
            raise TypeError(f"expected a number, not {type(value).__name__}")
        return value
    elif kind == "string":
        shapes = (str,)
    elif kind.endswith("[]") or kind.startswith("list<"):
        shapes = (list,)
    else:
        shapes = (list, str)
    if value is None:
        # A null array counts as empty.
        return 0
    if not isinstance(value, shapes):
        wanted = " or ".join(shape.__name__ for shape in shapes)
        raise TypeError(f"expected {wanted}, not {type(value).__name__}")
    return tree_size(value) if kind in TREE_TYPES else len(value)


def case_arguments(judge: dict, case: dict) -> list:
    """The values a case passes: a class case's are its constructor's."""
    if judge["kind"] == "class":
        arguments = case["input"][1]
        return arguments[0] if arguments else []
    return case["input"]


def argument_types(judge: dict) -> list[str]:
    """The type of each value `case_arguments` returns, lower-cased.

    A class case's values are its constructor's, typed by
    `constructorArgTypes` alone. A function's are typed by the codec the
    runners build them with where `argTypes` names one, else by `paramTypes`.
    """
    if judge["kind"] == "class":
        return [(kind or "").lower() for kind in judge.get("constructorArgTypes", [])]
    return [
        (codec or declared or "").lower()
        for codec, declared in zip_longest(
            judge.get("argTypes", []), judge.get("paramTypes", [])
        )
    ]


def bounded_indices(
    subject: str, names: list[str], nodes: list[int], lists: list[int]
) -> list[int]:
    """The argument positions a lower bound on `subject` applies to."""
    if subject == "number of nodes":
        # With two trees the count could be either one's, or their sum.
        return nodes if len(nodes) == 1 else []
    if subject == "list length":
        # Each list's own length, unlike a node count over two inputs.
        return lists
    name = subject.removesuffix(".length").removesuffix("[i]")
    return [names.index(name)] if name in names else []


def length_aliases(constraints: list[str], names: list[str]) -> dict[str, list[str]]:
    """Each name a constraint defines as a length, with the lengths it equals.

    `m == matrix.length, n == matrix[i].length` defines `m` and `n`, and
    `n == matrix.length == matrix[i].length` defines `n` as both, as do
    `board.length == n` and `board[i].length == n` together. A parameter named
    the same is not an alias, since its own value is what a bound reads. A
    constraint with any other clause, such as `n == a.length, or n == 1`,
    defines nothing, since that clause may allow another value.
    """
    aliases: dict[str, list[str]] = {}
    for constraint in constraints:
        defined = []
        for part in constraint.split(", "):
            links = part.split(" == ")
            lengths = [link for link in links if re.fullmatch(LENGTH, link)]
            named = [link for link in links if re.fullmatch(r"[A-Za-z_]\w*", link)]
            if len(named) != 1 or not lengths or len(lengths) + 1 != len(links):
                break
            defined.append((named[0], lengths))
        else:
            for name, lengths in defined:
                if name not in names:
                    known = aliases.setdefault(name, [])
                    known += [length for length in lengths if length not in known]
    return aliases


def measures(subject: str, aliases: dict[str, list[str]]) -> list[list[str]]:
    """What a bound on `subject` holds to its minimum, as sums of names.

    Each link of an equality is bounded, and an alias is the lengths it is
    defined by, one each, alone or inside a sum such as `m + n`.
    """
    return [
        list(atoms)
        for link in subject.split(" == ")
        for atoms in product(*(aliases.get(term, [term]) for term in link.split(" + ")))
    ]


def is_whole(
    subject: str, names: list[str], types: list[str], aliases: dict[str, list[str]]
) -> bool:
    """Whether `subject` is known to be a whole number.

    A package's types are free text and may be absent, so a parameter counts
    only when it is typed `integer`. A sum or an equality is whole when each
    name in it is, and an alias is a length.
    """
    atoms = [atom for measure in measures(subject, aliases) for atom in measure]
    if atoms != [subject]:
        return all(is_whole(atom, names, types, aliases) for atom in atoms)
    if subject in ("number of nodes", "list length") or subject.endswith(".length"):
        return True
    return (subject, "integer") in zip(names, types)


def lower_bounds(
    constraint: str,
    names: list[str],
    types: list[str],
    aliases: dict[str, list[str]],
) -> list[tuple[str, int]]:
    """Each subject a constraint bounds from below, with its minimum.

    A name further along the chain is at least the minimum too, and one more
    when it is a whole number after a `<`: in `1 <= k < nums.length`, the
    length is at least 2. An element is left out, and raises nothing after it,
    since an empty array has none.
    """
    if not LOWER_BOUND.fullmatch(constraint):
        return []
    minimum, *steps = re.split(r" (<=?) ", constraint)
    lowest = bound_value(minimum)
    bounds = []
    for operator, subjects in zip(steps[::2], steps[1::2]):
        step = [
            (
                subject,
                lowest + (operator == "<" and is_whole(subject, names, types, aliases)),
            )
            for subject in subjects.split(", ")
            if "[" not in subject
        ]
        bounds += step
        lowest = max(least for _, least in step)
    return bounds


def bound_placements(problem: dict, judge: dict):
    """Each lower bound the constraints state, with where a case holds it.

    Yields `(constraint, subject, lowest, atoms, positions)`, where `atoms`
    are the names one measure sums and `positions` the argument of each. A
    subject that names no argument of the judge has none, and a sum over a
    list or a tree count, which could be either input's, is not read.
    """
    names = [] if judge["kind"] == "class" else judge.get("paramNames", [])
    types = argument_types(judge)
    nodes = [
        index
        for index, kind in enumerate(types)
        if kind in TREE_TYPES | LIST_TYPES | GRAPH_TYPES
    ]
    lists = [index for index, kind in enumerate(types) if kind in LIST_TYPES]
    constraints = problem.get("constraints", [])
    aliases = length_aliases(constraints, names)
    for constraint in constraints:
        for subject, lowest in lower_bounds(constraint, names, types, aliases):
            # The number after a bound, as in the `10^4` of `1 <= n <= 10^4`.
            if re.fullmatch(rf"{NUMBER}(?: - \d+)?", subject):
                continue
            for atoms in measures(subject, aliases):
                places = [bounded_indices(atom, names, nodes, lists) for atom in atoms]
                if len(atoms) == 1:
                    found = [[index] for index in places[0]]
                else:
                    found = (
                        [[p[0] for p in places]]
                        if all(len(p) == 1 for p in places)
                        else []
                    )
                if not found:
                    yield constraint, subject, lowest, atoms, None
                for positions in found:
                    yield constraint, subject, lowest, atoms, positions


def unread_bounds(problem: dict, judge: dict) -> list[str]:
    """The constraints that start with a minimum the reader cannot place or read.

    One may still be partly checked: in `1 <= a.length == b.length`,
    `a.length` is held to the minimum even when `b` is not a parameter. A
    bound on element values alone (`nums[i]`, `Node.val`) is left out.
    """
    unplaced = {
        constraint
        for constraint, _, _, _, positions in bound_placements(problem, judge)
        if positions is None
    }
    value = r"(?:[A-Za-z_]\w*(?:\[\w+\])+|Node\.val)"
    values_alone = rf"-?\d[^<]* <=? {value}(?:, {value})*(?: <=? [^<]*)?"
    unmatched = {
        constraint
        for constraint in problem.get("constraints", [])
        if re.match(r"-?\d.* <=? ", constraint)
        and not LOWER_BOUND.fullmatch(constraint)
        and not re.fullmatch(values_alone, constraint)
    }
    return sorted(unplaced | unmatched)


def check_judge_case_bounds(problem: dict, judge: dict) -> None:
    """No judge case falls below a lower bound the constraints state.

    The interviewer gives those bounds when asked, so a case below one fails a
    candidate who relied on the answer. A class judge's cases pass constructor
    values, and it names no constructor parameter (`paramNames` names a
    method's), so a bound on a name, such as `1 <= capacity`, is not checked on
    it; a node count or list length is, by `constructorArgTypes`.

    A name a constraint defines as a length (`m == matrix.length`,
    `n == matrix[i].length`) is held to its bound as that length, the shortest
    row for the second, which a matrix with no rows does not break. So are a
    sum (`1 <= nums1.length + nums2.length`, or `1 <= m + n` over two integers
    or such names) and an equality in a chain (`1 <= a.length == b.length`),
    by each name in it that an argument gives.

    A constraint with anything past its bounds, such as `or n == 0` or
    `and value != -1`, is skipped, since that text may allow a value below
    the minimum. So are a bound on elements alone (`nums[i]`), and a minimum
    that is a decimal or strict (`-100.0 < x`).
    """
    types = argument_types(judge)
    for constraint, _, lowest, atoms, positions in bound_placements(problem, judge):
        if positions is None:
            continue
        for case in judge["cases"]:
            arguments = case_arguments(judge, case)
            # A Python task package may leave a defaulted argument out.
            if any(index >= len(arguments) for index in positions):
                continue
            # A matrix with no rows has no row that is too short. Inside a sum
            # its row length still counts as zero.
            if (
                len(atoms) == 1
                and atoms[0].endswith("[i].length")
                and arguments[positions[0]] in (None, [])
            ):
                continue
            try:
                sizes = [
                    bound_size(
                        atom,
                        # A judge may name a parameter without typing it.
                        types[index] if index < len(types) else "",
                        arguments[index],
                    )
                    for atom, index in zip(atoms, positions)
                ]
                # A null count is below any bound, and is reported as one.
                below = None in sizes or sum(sizes) < lowest
            except TypeError as error:
                raise RuntimeError(
                    f"{problem['id']}: case {case['label']!r} cannot be held to {constraint!r}: {error}"
                ) from None
            if below:
                raise RuntimeError(
                    f"{problem['id']}: case {case['label']!r} is below {constraint!r}"
                )


JUDGE_CASE_GAPS_SOURCE = ROOT / "problem-bank" / "judge-case-gaps.txt"


def judge_case_gaps() -> set[str]:
    """The temporary, counted list of judges still awaiting authored cases."""
    lines = JUDGE_CASE_GAPS_SOURCE.read_text().splitlines()
    header = next((line for line in lines if line.startswith("# GAPS: ")), None)
    declared = header.removeprefix("# GAPS: ") if header else ""
    if not declared.isdigit():
        raise RuntimeError("judge-case-gaps.txt starts with '# GAPS: N'")
    gaps = {line for line in lines if line and not line.startswith("#")}
    if len(gaps) != int(declared):
        raise RuntimeError(
            f"judge-case-gaps.txt declares {declared} gaps and lists {len(gaps)}"
        )
    return gaps


def check_judge_case_gaps(judges: dict) -> None:
    """Every exception is still needed, and every missing case is listed."""
    gaps = judge_case_gaps()
    unknown = gaps - set(judges)
    if unknown:
        raise RuntimeError(
            f"judge-case-gaps.txt names unknown judges: {sorted(unknown)}"
        )
    for problem_id, judge in judges.items():
        try:
            check_judge_case_coverage(problem_id, judge)
        except RuntimeError:
            if problem_id not in gaps:
                raise
        else:
            if problem_id in gaps:
                raise RuntimeError(
                    f"{problem_id}: judge now passes; remove it from judge-case-gaps.txt"
                )


def posed(problem: dict, judge: dict, variant: dict) -> tuple[dict, dict]:
    """The bank entry and judge with the variant's names in place of the published ones.

    The bank keeps the names LeetCode publishes, so a scaffolded or refreshed
    entry needs no hand edits; the rename is declared once in the variant and
    applied here to everything that ships or reaches the interviewer.
    """
    # Printed beside OK or FAIL, so a label written against a published
    # parameter, "magazine too short", says it to the candidate on every run. The
    # entry point is not renamed there; check_labels refuses it instead.
    worded = {**variant.get("terms", {}), **variant.get("parameters", {})}
    renames = dict(worded)
    if "entry" in variant:
        renames[judge["entry"]] = variant["entry"]
    # C passes an array with its length beside it, `pointsSize` and
    # `pointsColSize`, so a renamed parameter is a prefix there as well.
    prefixes = dict(variant.get("parameters", {}))
    if "className" in variant:
        old, new = judge["className"], variant["className"]
        renames[old] = new
        # C has no classes, so its starters spell the class as a lower-camel
        # prefix on every function: `minStackCreate`, `lRUCacheGet`.
        prefixes[old[0].lower() + old[1:]] = new[0].lower() + new[1:]

    def renamed(text: str) -> str:
        for old, new in renames.items():
            text = re.sub(rf"\b{re.escape(old)}\b", new, text)
        for old, new in prefixes.items():
            text = re.sub(rf"\b{re.escape(old)}(?=[A-Z])", new, text)
        return text

    def reworded(text: str) -> str:
        """Prose, so only the names that are nouns in it are substituted.

        An entry point is usually an English verb: `jump`, `trap`, `rotate`,
        `merge`, `search`, `rob`. Running the full rename over a sentence turns
        "take one jump" into "take one fewestFlights", which is not a leak
        fixed but a sentence broken. Parameters and terms are the names that
        actually identify the published exercise in prose, and they read as
        nouns where they appear. `check_labels` declines the entry point in
        case labels for the same reason.

        One pass, so a rename cannot feed the next one: a new name that is
        also a published one stays put.
        """
        return re.sub(
            r"\b\w+\b", lambda word: worded.get(word.group(), word.group()), text
        )

    judge = {
        **judge,
        "cases": [
            {
                **case,
                "label": reworded(case["label"]),
            }
            for case in judge["cases"]
        ],
    }
    if "entry" in variant:
        judge["entry"] = variant["entry"]
    if "className" in variant:
        # A class judge calls the class by name and lists the constructor as the
        # first operation of every case, and a leftover `entry` on one is the
        # published camel-case name that nothing reads.
        judge.pop("entry", None)
        judge["className"] = variant["className"]
        judge["cases"] = [
            {
                **case,
                "input": [
                    [
                        renames.get(operation, operation)
                        for operation in case["input"][0]
                    ],
                    *case["input"][1:],
                ],
            }
            for case in judge["cases"]
        ]
        # Class methods do not carry a return type in the source bank. The
        # harness must still know which calls are void when a candidate adds a
        # case without an expected result, so publish that stable property once
        # in the judge rather than infer it from the candidate's case.
        judge["methodReturnTypes"] = method_return_types(judge)
    if "paramNames" in judge:
        judge["paramNames"] = [renames.get(name, name) for name in judge["paramNames"]]
    problem = {
        **problem,
        "starterCode": {
            language: renamed(code) for language, code in problem["starterCode"].items()
        },
        "constraints": [renamed(line) for line in problem["constraints"]],
        # `optimal` and `pitfalls` were written against the published problem
        # and were left unrenamed while everything around them moved. They are
        # not reviewer-only notes: `build_instructions_for_plan` interpolates
        # both into the live prompt, where the interviewer may say either
        # aloud, and the post-interview debrief stamps them into the report the
        # candidate reads. So they are renamed with the rest of the prose
        # rather than filtered at each consumer afterwards. `summary` is not
        # renamed: it reaches only `report_brief`, which is deliberately given
        # the published problem alongside the scenario.
        "optimal": reworded(problem["optimal"]),
        "pitfalls": reworded(problem["pitfalls"]),
    }
    return problem, judge


def checked_text(problem_id: str, variant: object) -> dict:
    """The variant's prose, each field held to its size and to spoken text."""
    optional = {"entry", "className", "parameters", "terms", *CATALOG_ONLY_KEYS}
    if (
        not isinstance(variant, dict)
        or not VARIANT_KEYS <= set(variant) <= VARIANT_KEYS | optional
    ):
        raise RuntimeError(
            f"{problem_id}: a variant has exactly {sorted(VARIANT_KEYS)}"
        )
    for at, item in enumerate(
        sized(problem_id, "clarifications", variant["clarifications"], 3, 6)
    ):
        if not isinstance(item, dict) or set(item) != {"question", "answer"}:
            raise RuntimeError(
                f"{problem_id}: clarifications[{at}] is a question and an answer"
            )
        spoken_text(problem_id, f"clarifications[{at}].question", item["question"])
        spoken_text(problem_id, f"clarifications[{at}].answer", item["answer"])
    return {
        "title": spoken_text(problem_id, "title", variant["title"]),
        "brief": text_list(problem_id, "brief", variant["brief"], 1, 3),
        # The exact contract in the scenario's words. The interviewer judges
        # from this rather than from the published statement, which names the
        # problem as often as it states it.
        "contract": spoken_text(problem_id, "contract", variant["contract"]),
        "follow_ups": text_list(problem_id, "followUps", variant["followUps"], 2, 3),
        "hints": text_list(problem_id, "hints", variant["hints"], 3, 3),
    }


# Variant fields only the catalog carries: the interviewer's private probes,
# the reference complexity and which clarifications state an input limit. A
# task package has its own schema, so a task made from a catalog problem leaves
# them behind (`task_variant`).
CATALOG_ONLY_KEYS = ("probes", "referenceComplexity", "limitClarifications")

# The forms a reference complexity may take, over one or two declared
# variables. A closed set, so a candidate's stated complexity can be compared
# with it mechanically rather than read as prose.
COMPLEXITY_FORMS = (
    r"O\(1\)",
    r"O\(log [a-z]\)",
    r"O\([a-z]\)",
    r"O\([a-z] log [a-z]\)",
    r"O\([a-z]\^2\)",
    r"O\([a-z] \+ [a-z]\)",
    r"O\([a-z] \* [a-z]\)",
    r"O\(2\^[a-z]\)",
)


def task_variant(variant: dict) -> dict:
    """A catalog variant as a task package stores it: without the fields only
    the catalog carries."""
    return {
        key: value for key, value in variant.items() if key not in CATALOG_ONLY_KEYS
    }


def shaped(problem_id: str, where: str, value: object, keys: set) -> dict:
    """`value` as an object with exactly `keys`."""
    if not isinstance(value, dict) or set(value) != keys:
        raise RuntimeError(f"{problem_id}: {where} has exactly {sorted(keys)}")
    return value


def check_probes(problem_id: str, variant: dict) -> None:
    """The points a candidate has to state before the approach counts.

    Optional: 2 to 4 probes, each a short lowercase id and a criterion in
    spoken text. The phase judge reads them; the candidate and the live
    interviewer never do.
    """
    if "probes" not in variant:
        return
    probes = variant["probes"]
    for at, probe in enumerate(sized(problem_id, "probes", probes, 2, 4)):
        shaped(problem_id, f"probes[{at}]", probe, {"id", "criterion"})
        if not isinstance(probe["id"], str) or not re.fullmatch(
            r"[a-z][a-z0-9-]{0,31}", probe["id"]
        ):
            raise RuntimeError(
                f"{problem_id}: probe id {probe['id']!r} is not a short id"
            )
        spoken_text(problem_id, f"probes[{at}].criterion", probe["criterion"])
    if twice := repeated([probe["id"] for probe in probes]):
        raise RuntimeError(f"{problem_id}: probe id {twice} is repeated")


def check_limit_clarifications(problem_id: str, variant: dict) -> None:
    """Which clarifications state an input limit, by position, in order.

    Optional. The live interviewer answers those through `read_constraints`
    rather than holding them, since a limit held in its prompt was cited
    unasked; every other clarification stays in the prompt.
    """
    if "limitClarifications" not in variant:
        return
    limits = variant["limitClarifications"]
    count = len(variant["clarifications"])
    if (
        not isinstance(limits, list)
        or not limits
        or any(type(at) is not int or not 0 <= at < count for at in limits)
        or limits != sorted(set(limits))
    ):
        raise RuntimeError(
            f"{problem_id}: limitClarifications lists clarification positions, "
            "each once, in order"
        )


def check_complexity(problem_id: str, variant: dict) -> None:
    """The reference solution's time and space, in a closed set of forms.

    Optional. Every variable a form uses is declared in `variables`, with the
    quantity it measures, and every declared variable is used; `O(1)` for both
    declares none.
    """
    if "referenceComplexity" not in variant:
        return
    complexity = variant["referenceComplexity"]
    shaped(
        problem_id, "referenceComplexity", complexity, {"time", "space", "variables"}
    )
    declared = complexity["variables"]
    if not isinstance(declared, dict):
        raise RuntimeError(f"{problem_id}: referenceComplexity declares its variables")
    for name, meaning in declared.items():
        if not re.fullmatch(r"[a-z]", name):
            raise RuntimeError(
                f"{problem_id}: complexity variable {name!r} is one lowercase letter"
            )
        spoken_text(problem_id, f"referenceComplexity.variables.{name}", meaning)
    used = set()
    for side in ("time", "space"):
        form = complexity[side]
        if not isinstance(form, str) or not any(
            re.fullmatch(pattern, form) for pattern in COMPLEXITY_FORMS
        ):
            raise RuntimeError(
                f"{problem_id}: {side} {form!r} is not a complexity form"
            )
        # A sum or product of one variable with itself is `O(v)` or `O(v^2)`
        # spelled another way, which a closed set exists to rule out.
        if re.fullmatch(r"O\(([a-z]) [+*] \1\)", form):
            raise RuntimeError(
                f"{problem_id}: {side} {form!r} is not a complexity form"
            )
        # The letters of a form are its variables; "log" is a word.
        letters = set(re.findall(r"(?<![a-z])[a-z](?![a-z])", form))
        if undeclared := letters - declared.keys():
            raise RuntimeError(
                f"{problem_id}: {side} uses undeclared {sorted(undeclared)}"
            )
        used |= letters
    if unused := declared.keys() - used:
        raise RuntimeError(
            f"{problem_id}: complexity variable {sorted(unused)} is never used"
        )


def check_private_names(problem_id: str, judge: dict, variant: dict) -> None:
    """Probe criteria and complexity variables use no published identifier.

    The rest of the variant's prose is renamed on the way out; these are not,
    so `searchMatrix` in a criterion would reach the interviewer as written.
    """
    published = [
        judge[key] for key in ("entry", "className") if isinstance(judge.get(key), str)
    ]
    # The starter words the variant renames are published names as well.
    terms = variant.get("terms")
    if isinstance(terms, dict):
        published += [name for name in terms if isinstance(name, str)]
    private = [
        *(probe["criterion"] for probe in variant.get("probes") or []),
        *(variant.get("referenceComplexity") or {}).get("variables", {}).values(),
    ]
    for name in published:
        if any(re.search(rf"\b{re.escape(name)}\b", text) for text in private):
            raise RuntimeError(f"{problem_id}: private prose names {name}")


# Openers that start a second question after the first one closed, whether or
# not the author ended it with a question mark: "...? What about one coin."
SECOND_QUESTION = re.compile(
    r"\?\s+(?:what about|how about|what if|why|when would|how would|which"
    r"|does|do|is|are|can|could|would|should)\b",
    re.IGNORECASE,
)


# A second ask joined into the same question: ", and which ...?", ", or how
# ...?". The second clause opens on a question word of its own, so it asks
# again rather than adding to the first.
JOINED_ASK = re.compile(
    r",\s+(?:and|or)\s+(?:what|which|how|why|when|where|who|whose|does|do|did"
    r"|is|are|can|could|would|should|will|has|have)\b",
    re.IGNORECASE,
)


def check_one_question(problem_id: str, variant: dict) -> None:
    """Each hint and follow-up, said as one interviewer turn, asks one question.

    At most one question mark outside quotes, no second question opened after
    it, and no second ask joined into it by a comma and a question word: two
    questions in one turn is what candidates heard as a barrage, and they
    answered only the first. A catalog rule only: a task package
    already handed out keeps the lines it was built with.
    """
    for where in ("hints", "followUps"):
        for at, line in enumerate(variant[where]):
            # Quoted text is a literal; an apostrophe inside a word is not a
            # quote ("don't").
            unquoted = re.sub(r'"[^"]*"', '""', line)
            unquoted = re.sub("\u201c[^\u201d]*\u201d", '""', unquoted)
            unquoted = re.sub(r"(?<![A-Za-z])'[^']*'(?![A-Za-z])", "''", unquoted)
            if (
                unquoted.count("?") > 1
                or SECOND_QUESTION.search(unquoted)
                or JOINED_ASK.search(unquoted)
            ):
                raise RuntimeError(f"{problem_id}: {where}[{at}] must ask one question")


def check_new_names(problem: dict, judge: dict, variant: dict) -> None:
    """Every name the variant gives is new: entry or class, parameters, terms."""
    problem_id = problem["id"]
    # Both kinds are renamed: a function by its entry point, a class by its
    # name, since `LRUCache` on screen names the problem as plainly as a title.
    declared = "entry" if judge["kind"] == "function" else "className"
    if declared not in variant or ({"entry", "className"} - {declared}) & set(variant):
        raise RuntimeError(
            f"{problem_id}: a {judge['kind']} problem declares a new {declared}"
        )
    # Every name a variant gives, entry point, class, parameters and terms, is
    # held to the same list of names it may not bring back.
    published_names = {
        camel_words(name)
        for name in (problem.get("title"), judge.get("entry"), judge.get("className"))
        if name
    }
    pattern = r"[a-z][A-Za-z0-9]+" if declared == "entry" else r"[A-Z][A-Za-z0-9]+"
    if (
        not re.fullmatch(pattern, str(variant[declared]))
        or camel_words(variant[declared]) in published_names
    ):
        raise RuntimeError(
            f"{problem_id}: {declared} {variant[declared]!r} is not a new name"
        )
    parameters = variant.get("parameters", {})
    if not isinstance(parameters, dict) or not set(parameters) <= set(
        judge.get("paramNames", [])
    ):
        raise RuntimeError(f"{problem_id}: parameters renames only judge parameters")
    # Words a starter snippet carries that are neither the entry point nor a
    # parameter, such as a comment naming the published node type.
    terms = variant.get("terms", {})
    if not isinstance(terms, dict) or not all(
        re.fullmatch(r"[A-Za-z][A-Za-z0-9]*", str(word))
        for pair in terms.items()
        for word in pair
    ):
        raise RuntimeError(
            f"{problem_id}: terms maps one identifier-like word to another"
        )
    # A rename into the published entry point would put it back everywhere the
    # rename reaches, labels included.
    for target in [*parameters.values(), *terms.values()]:
        if camel_words(str(target)) in published_names:
            raise RuntimeError(f"{problem_id}: {target!r} is the published name")


def spoken_prose(text: dict, variant: dict) -> list[tuple[str, str]]:
    """Every line of variant prose the candidate or interviewer reads, by where.

    The brief and contract are on the page or in the prompt; the follow-ups,
    hints and clarifications reach the interviewer, who may say any of them
    aloud. One list, so a check over prose cannot miss a field another covers.
    """
    return [
        ("contract", text["contract"]),
        *[(f"brief[{at}]", line) for at, line in enumerate(text["brief"])],
        *[(f"followUps[{at}]", line) for at, line in enumerate(text["follow_ups"])],
        *[(f"hints[{at}]", line) for at, line in enumerate(text["hints"])],
        *[
            (f"clarifications[{at}].{part}", item[part])
            for at, item in enumerate(variant["clarifications"])
            for part in ("question", "answer")
        ],
        # Private: only the phase judge reads them, held to the same rules so
        # no source title or published example reaches a model either.
        *[
            (f"probes[{at}].criterion", probe["criterion"])
            for at, probe in enumerate(variant.get("probes", []))
        ],
        *[
            (f"referenceComplexity.variables.{name}", meaning)
            for name, meaning in variant.get("referenceComplexity", {})
            .get("variables", {})
            .items()
        ],
    ]


def check_source_absent(
    problem: dict, variant: dict, text: dict, shipped: dict, graded: dict
) -> None:
    """The source title and site appear nowhere the browser receives."""
    problem_id, title = problem["id"], problem["title"]
    # The reference notes join the variant under the site check, not only the
    # title one: both are interpolated into the live prompt and stamped into
    # the debrief, so the site can reach a candidate through either.
    named_here = json.dumps([variant, shipped["optimal"], shipped["pitfalls"]])
    if "leetcode" in named_here.lower():
        raise RuntimeError(f"{problem_id}: a variant never names the source site")
    for where, line in [("title", text["title"]), *spoken_prose(text, variant)]:
        if names_source(title, line):
            raise RuntimeError(f"{problem_id}: {where} names the source title")

    # What the editor opens with, and what the browser runs: the starters and
    # every judge case, labels, inputs and expected values alike.
    for language, code in shipped["starterCode"].items():
        if names_source(title, code):
            raise RuntimeError(
                f"{problem_id}: the {language} starter names the source title"
            )
    for case in graded["cases"]:
        if names_source(title, json.dumps(case)):
            raise RuntimeError(
                f"{problem_id}: judge case {case['label']!r} names the source title"
            )
    for at, line in enumerate(shipped["constraints"]):
        if names_source(title, line):
            raise RuntimeError(
                f"{problem_id}: constraints[{at}] names the source title"
            )
    # The reference notes, for the reason the rename above gives: both reach
    # the candidate, one through the live prompt and one through the debrief.
    for where in ("optimal", "pitfalls"):
        if names_source(title, shipped[where]):
            raise RuntimeError(f"{problem_id}: {where} names the source title")


def check_entry_named(
    problem_id: str, brief: list, shipped: dict, graded: dict
) -> None:
    """The brief names what the judge calls, and every starter defines it."""
    name = graded["className"] if graded["kind"] == "class" else graded["entry"]
    if not any(re.search(rf"\b{re.escape(name)}\b", line) for line in brief):
        raise RuntimeError(f"{problem_id}: the brief never names {name}")
    for language, code in shipped["starterCode"].items():
        if not re.search(rf"\b{re.escape(name)}\b", code):
            raise RuntimeError(
                f"{problem_id}: the {language} starter does not define {name}"
            )


def class_members(code: str, class_name: str) -> str | None:
    """The member declarations of one class, with nested bodies blanked out.

    A method body, a nested type or another class can declare an operation's
    name too, so only text at the class's own brace depth is kept.
    """
    opened = re.search(
        rf"\b(?:class|struct)[ \t]+{re.escape(class_name)}\b[^;{{]*\{{", code
    )
    if opened is None:
        return None
    kept, depth = [], 1
    for char in code[opened.end() :]:
        if char == "{":
            kept.append(char if depth == 1 else " ")
            depth += 1
        elif char == "}":
            depth -= 1
            if depth == 0:
                break
            kept.append(char if depth == 1 else " ")
        else:
            kept.append(char if depth == 1 or char == "\n" else " ")
    return "".join(kept)


def method_return_types(judge: dict) -> dict:
    """Each operation of a class judge, `void` when every case expects null."""
    returns = {}
    for case in judge["cases"]:
        for operation, expected in zip(case["input"][0], case["expected"]):
            if operation != judge["className"]:
                returns[operation] = (
                    "value" if expected is not None else returns.get(operation, "void")
                )
    return returns


def check_method_return_types(problem_id: str, shipped: dict, graded: dict) -> None:
    """Each class operation's kind is the one its starters declare.

    `posed` infers the kind from the expected values alone, and every harness
    drops what a void call returns. A value-returning operation whose cases all
    expect null would ship as void and accept any return value in every
    language, so each kind is held to the return type the C++ starter states,
    and to the python annotation where the python starter gives one.
    """
    if graded["kind"] != "class":
        return
    # The python starter is held to the cases whether or not a cpp one ships,
    # so a python starter that drifts from its cpp sibling fails generation.
    check_python_return_types(problem_id, shipped, graded)
    code = shipped["starterCode"].get("cpp")
    if code is None:
        return  # A packaged class task may ship only a python starter.
    # A brace in a comment or a literal would throw off the depth count that
    # finds the class body, and a line inside a block comment can read as a
    # declaration: a commented-out `int top();`. A comment stays a space, as
    # in translation phase 3, so `int/**/top()` keeps its two tokens.
    code = re.sub(
        r"\"(?:\\.|[^\"\\\n])*\"|'(?:\\.|[^'\\\n])*'|/\*.*?\*/|//[^\n]*",
        lambda m: '""' if m[0][0] in "\"'" else " ",
        code,
        flags=re.DOTALL,
    )
    members = class_members(code, graded["className"])
    if members is None:
        raise RuntimeError(
            f"{problem_id}: the cpp starter does not define {graded['className']}"
        )
    for operation, kind in graded["methodReturnTypes"].items():
        declared = {}
        for found in re.finditer(
            rf"(?:^|(?<=[;}}]))[ \t]*(?:\[\[[^\]]*\]\][ \t]*)*(?P<type>[A-Za-z_][\w:<>, \t*&]*?[ \t*&])"
            rf"{re.escape(operation)}[ \t]*\((?P<rest>[^{{;]*)",
            members,
            re.MULTILINE,
        ):
            returned = " ".join(found["type"].split())
            if returned.split()[-1] == "auto":
                # `auto top() -> void` states its type after the parameters,
                # before any `override`, `final` or pure specifier.
                trailing = re.search(
                    r"\)[^)]*?->(?P<type>[^{;=]+?)(?:\s+(?:override|final))*\s*(?:=[^;]*)?$",
                    found["rest"],
                )
                if trailing is None:
                    raise RuntimeError(
                        f"{problem_id}: the cpp starter declares {operation} as "
                        "auto without a trailing return type"
                    )
                returned = " ".join(trailing["type"].split())
            declared["void" if returned.split()[-1] == "void" else "value"] = returned
        if not declared:
            raise RuntimeError(
                f"{problem_id}: the cpp starter does not declare {operation}"
            )
        if len(declared) > 1:
            # The judge calls an operation by name, so overloads that disagree
            # leave its kind undecided.
            raise RuntimeError(
                f"{problem_id}: the cpp starter overloads {operation} as both "
                f"void and {declared['value']}"
            )
        ((starter_kind, returned),) = declared.items()
        if kind != starter_kind:
            raise RuntimeError(
                f"{problem_id}: the cases make {operation} {kind}, "
                f"but the cpp starter returns {returned}"
            )


def python_methods(
    code: str, class_name: str
) -> dict[str, ast.FunctionDef | ast.AsyncFunctionDef] | None:
    """The method nodes of class `class_name`, by name."""
    code = code.replace("\r\n", "\n").replace("\r", "\n")
    lines = code.split("\n")
    raw = tokenize.generate_tokens(io.StringIO(code).readline)
    tokens = [t for t in raw if t.type not in (tokenize.NL, tokenize.COMMENT)]
    skip = (tokenize.INDENT, tokenize.DEDENT, tokenize.ENDMARKER)
    heads, head, depth = [], None, 0
    for t in tokens:
        if head is None and t.type not in skip and t.string != "async":
            head = t.string
        heads.append(head)
        if t.type == tokenize.OP:
            depth += (t.string in "([{") - (t.string in ")]}")
            if t.string == ":" and not depth:
                head = ":"  # The rest of the line is the header's one-line body.
        if t.type == tokenize.NEWLINE:
            head = None
    for i, (colon, end, after) in enumerate(zip(tokens, tokens[1:], tokens[2:])):
        is_block = colon.string == ":" and end.type == tokenize.NEWLINE
        if is_block and after.type != tokenize.INDENT and heads[i] in ("def", "class"):
            row, col = colon.end
            lines[row - 1] = f"{lines[row - 1][:col]} ...{lines[row - 1][col:]}"
    body = ast.parse("\n".join(lines)).body
    classes = [n for n in body if isinstance(n, ast.ClassDef) and n.name == class_name]
    if not classes:
        return None
    kinds = (ast.FunctionDef, ast.AsyncFunctionDef)
    return {node.name: node for node in classes[-1].body if isinstance(node, kinds)}


def unquote(note: ast.expr | None) -> ast.expr | None:
    """A quoted annotation read as the expression it quotes, when it is one."""
    if isinstance(note, ast.Constant) and isinstance(note.value, str):
        with contextlib.suppress(SyntaxError):
            return ast.parse(note.value.strip(), mode="eval").body
    return note


def check_python_return_types(problem_id: str, shipped: dict, graded: dict) -> None:
    """Hold each kind to the python annotation: `-> None` is void, else value."""
    code = shipped["starterCode"].get("python")
    if code is None:
        return
    try:
        methods = python_methods(code, graded["className"])
    except (tokenize.TokenError, SyntaxError) as error:
        raise RuntimeError(
            f"{problem_id}: the python starter does not parse: {error}"
        ) from error
    if methods is None:
        raise RuntimeError(
            f"{problem_id}: the python starter does not define {graded['className']}"
        )
    for operation, kind in graded["methodReturnTypes"].items():
        if operation not in methods:
            raise RuntimeError(
                f"{problem_id}: the python starter does not declare {operation}"
            )
        node = methods[operation]
        if isinstance(node, ast.AsyncFunctionDef):
            raise RuntimeError(
                f"{problem_id}: the python starter declares {operation} async"
            )
        note = unquote(node.returns)
        if note is None:
            continue
        void = isinstance(note, ast.Constant) and note.value is None
        if kind != ("void" if void else "value"):
            raise RuntimeError(
                f"{problem_id}: the cases make {operation} {kind}, "
                f"but the python starter returns {ast.unparse(note)}"
            )


def check_c_return_size_ownership(problem_id: str, shipped: dict) -> None:
    """A C array returned through returnSize states who frees its storage."""
    code = shipped["starterCode"].get("c")
    if code is None or not re.search(r"\breturnSize\b", code):
        return
    comments = "\n".join(re.findall(r"/\*.*?\*/|//[^\n]*", code, re.DOTALL))
    if not re.search(
        r"malloced.*caller calls free", comments, re.IGNORECASE | re.DOTALL
    ):
        raise RuntimeError(
            f"{problem_id}: C starter with returnSize needs the malloc/free note"
        )


def published_cases(problem: dict, judge: dict) -> tuple[set, set]:
    """What the published examples give away, and which judge cases repeat it.

    Returns the values a prose line may not walk through, and the indexes of the
    judge cases a page may not show.
    """
    # Compared by the values an input holds, not by how it is written: the
    # published examples spell `x = 2.00000` and `addNum(1), addNum(2)` where a
    # judge case holds 2 and a list of operations.
    # A class example is published as calls, `addNum(1), addNum(2)`, or as the
    # judge's two lists; either way only its argument values say which case it is.
    operations = {judge.get("className")} | {
        name
        for case in judge["cases"]
        if judge["kind"] == "class"
        for name in case["input"][0]
    }
    published_inputs = {
        tuple(
            value for value in input_values(example["input"]) if value not in operations
        )
        for example in problem["examples"]
    }
    # A function case is published by any one argument of a published example,
    # a class case only by its whole argument list: its operation names repeat
    # across every case.
    published_arguments = (
        set()
        if judge["kind"] == "class"
        else {
            values
            for example in problem["examples"]
            for values in example_arguments(example["input"])
        }
    )
    published = {
        at
        for at, case in enumerate(judge["cases"])
        if (
            input_values(compact(case["input"][1]))
            if judge["kind"] == "class"
            else input_values(case_input(judge, case))
        )
        in published_inputs
        or any(
            input_values(compact(argument)) in published_arguments
            for argument in case["input"]
        )
    }
    return published_inputs | published_arguments, published


def rendered_examples(problem: dict, variant: dict, graded: dict) -> tuple[list, set]:
    """The examples as the page shows them, and the judge cases they show."""
    problem_id = problem["id"]
    cases = graded["cases"]
    examples = []
    shown = set()
    for at, example in enumerate(
        sized(problem_id, "examples", variant["examples"], 1, 2)
    ):
        if (
            not isinstance(example, dict)
            or not {"case"} <= set(example) <= {"case", "output", "explanation"}
            or example["case"] not in range(len(cases))
        ):
            raise RuntimeError(f"{problem_id}: examples[{at}] names one judge case")
        case = cases[example["case"]]
        shown.add(example["case"])
        # An override only where the judge's expected value is not what a reader
        # should see: the kept prefix of an in-place compaction, say, or one of
        # several accepted orders.
        rendered = {
            "input": case_input(graded, case),
            "output": compact(case["expected"]),
        }
        for key in ("output", "explanation"):
            if key in example:
                rendered[key] = spoken_text(
                    problem_id, f"examples[{at}].{key}", example[key]
                )
        # Judge data is on the page too, and a published sample sentence can
        # carry the title: "This is an example of text justification."
        if problem.get("title") and names_source(
            problem["title"], " ".join(rendered.values())
        ):
            raise RuntimeError(f"{problem_id}: examples[{at}] names the source title")
        examples.append(rendered)
    return examples, shown


def check_prose_quotes_nothing(
    problem_id: str, variant: dict, text: dict, quotable: set
) -> None:
    """No line the candidate or interviewer reads walks a published example."""
    prose = [
        *(line for _, line in spoken_prose(text, variant)),
        *(
            example[key]
            for example in variant["examples"]
            for key in ("output", "explanation")
            if key in example
        ),
    ]
    for quoted in quotable:
        for line in prose:
            if quotes_example(quoted, line):
                raise RuntimeError(
                    f"{problem_id}: {line[:60]!r} repeats a published example"
                )


def validated_variant(problem: dict, judge: dict, variant: object) -> dict:
    """The checks that keep a scenario gradeable and keep the source out of it.

    Gradeable: every example on the page is a real judge case, and the entry
    point the brief names is the one every starter snippet defines and the judge
    calls. Out of it: the source title is nowhere in what the candidate reads,
    and the entry point is not the published name.

    Returns the posed problem, the posed judge and the examples as the page
    shows them.
    """
    judge_options(judge)
    problem_id = problem["id"]
    text = checked_text(problem_id, variant)
    check_probes(problem_id, variant)
    check_limit_clarifications(problem_id, variant)
    check_complexity(problem_id, variant)
    check_private_names(problem_id, judge, variant)
    check_new_names(problem, judge, variant)
    shipped, graded = posed(problem, judge, variant)
    check_labels(problem_id, {**judge, "cases": graded["cases"]})
    original = not is_imported(problem)
    if not original:
        check_source_absent(problem, variant, text, shipped, graded)
    check_entry_named(problem_id, text["brief"], shipped, graded)
    check_method_return_types(problem_id, shipped, graded)
    check_c_return_size_ownership(problem_id, shipped)
    quotable, published = (
        published_cases(problem, judge) if not original else (set(), set())
    )
    examples, shown = rendered_examples(problem, variant, graded)
    if not original:
        check_prose_quotes_nothing(problem_id, variant, text, quotable)
    # The published examples are the most recognisable thing about a problem:
    # "pwwkew" or "paper" and "title" name it as surely as the title does. None
    # of them is shown, so a judge built only from them needs a case of its own.
    if shown & published:
        raise RuntimeError(
            f"{problem_id}: examples show published case {min(shown & published)}"
        )
    return {"problem": shipped, "judge": graded, "examples": examples}


def validated_variants(problems: list[dict], judges: dict, variants: object) -> dict:
    """Every problem's variant, in bank order, each validated against its judge.

    `variants` is the parsed bank file, handed in like the judges.
    """
    if not isinstance(variants, dict):
        raise RuntimeError("variants must be a JSON object keyed by problem id")
    check_judge_case_gaps(judges)
    ids = [problem["id"] for problem in problems]
    if list(variants) != ids:
        raise RuntimeError(
            "variants must list every problem once, in bank order; "
            f"missing {sorted(set(ids) - set(variants))}, extra {sorted(set(variants) - set(ids))}"
        )
    validated = {}
    for problem in problems:
        judge = judges[problem["id"]]
        variant = variants[problem["id"]]
        validated[problem["id"]] = {
            **validated_variant(problem, judge, variant),
            "variant": variant,
        }
        # After the shape checks, so a malformed variant gets their message.
        check_one_question(problem["id"], variant)
        # Here and in `load_bank` rather than in `validated_variant`, which
        # also opens a set already built: a built version is never
        # overwritten, so a case it holds below a bound stays openable.
        check_judge_case_bounds(problem, judge)
    check_page_names([variant["title"] for variant in variants.values()], ids)
    return validated


def page_slug(title: str) -> str:
    """The name the interview URL carries, from the scenario rather than the id.

    The id is LeetCode's slug, and `?problem=coin-change` in the address bar
    names the problem before the page has rendered. The id still keys history,
    tokens and the agent, so it stays inside the page and in the judge's file
    name, where only a reader of the network panel sees it.
    """
    return re.sub(r"[^a-z0-9]+", "-", title.lower()).strip("-")


def check_page_names(titles: list[str], ids: list[str]) -> None:
    pages = [page_slug(title) for title in titles]
    if len(set(pages)) != len(pages):
        raise RuntimeError("variant titles must be unique, and unique as page names")
    # An old link carries an id, and the loader tries a page of that name before
    # the alias map, so a page named like another problem's id would take over
    # that problem's links.
    taken = sorted(set(pages) & set(ids))
    if taken:
        raise RuntimeError(f"page names must not equal a problem id: {taken}")


# What an import leaves behind when it drops the code a page was built around:
# headings and links pointing at nothing. A reviewer told to find "the full
# solution here" is reading a web page, not notes.
GUIDE_FURNITURE = (
    "```",
    "You can find the full",
    "Java Solution",
    "Explanation of the Solution",
)


def validated_guides(problems: list[dict], guides: object = None) -> dict:
    """The notes by problem, in bank order. `guides` is the parsed document,
    read from problem-bank/guides.json when it is not handed in."""
    if guides is None:
        guides = read_json(GUIDE_SOURCE)
    if not isinstance(guides, dict) or set(guides) != {
        "source",
        "note",
        "license",
        "notes",
    }:
        raise RuntimeError("guides.json has exactly source, note, license and notes")
    license_text = (
        "\n".join(guides["license"]) if isinstance(guides["license"], list) else ""
    )
    if (
        "Permission is hereby granted" not in license_text
        or "Copyright (c)" not in license_text
    ):
        raise RuntimeError("guides.json must carry the license its notes came under")
    ids = [problem["id"] for problem in problems]
    notes = guides["notes"]
    if not isinstance(notes, dict) or not set(notes) <= set(ids):
        raise RuntimeError(
            f"guides.json notes name problems the bank does not have: {sorted(set(notes) - set(ids))}"
        )
    for problem_id, text in notes.items():
        if not named(text) or not text.isascii():
            raise RuntimeError(f"{problem_id}: a guide note is non-empty ASCII text")
        for furniture in GUIDE_FURNITURE:
            if furniture in text:
                raise RuntimeError(
                    f"{problem_id}: a guide note still carries {furniture!r}"
                )
    return {problem_id: notes[problem_id] for problem_id in ids if problem_id in notes}
