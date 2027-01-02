"""Instructor packaging of structurally validated task sets; no publication."""

from __future__ import annotations

import base64
import contextlib
import hashlib
import hmac
import json
import re
import os
import tempfile
from pathlib import Path

from .bank import ROOT, parse_json, read_json, validated_problem_data, write_json
from .rules import check_judge_case_bounds, task_variant, validated_variant
from .task_structure import structural
from .tasks import (
    DEFAULTS,
    TASK_ID,
    VARIABLE,
    identifier,
    task_languages,
    validated_sidecars,
)

PACKAGE_KEYS = {
    "packageVersion",
    "setId",
    "setVersion",
    "rules",
    "problems",
    "judges",
    "variants",
    "sidecars",
}
# A defense set (docs/mycpu-defense.md) holds the course settings in place of a
# bank; CodeTrial poses its one task, `defense`, from a record it ships.
DEFENSE_KEYS = {"packageVersion", "setId", "setVersion", "rules", "defense"}
DEFENSE_FIELDS = {
    "course",
    "salt",
    "lines",
    "tasks",
    "bugs",
    "specSeconds",
    "modelSeconds",
    "simSeconds",
}
DEFENSE_TASK = "defense"
DEFENSE_NAME = re.compile(r"[A-Za-z0-9_.-]{1,64}")
DEFENSE_TASK_DIR = re.compile(r"[1-5]-[A-Za-z0-9_.-]{1,62}")
DEFENSE_EXERCISE = re.compile(r"[0-9]+\.[0-9]+")
MANIFEST_KEYS = {
    "packageVersion",
    "setId",
    "setVersion",
    "salt",
    "ciphertextSha256",
    "ciphertextBytes",
}
RULE_KEYS = {
    "durationMin",
    "maxHintRungs",
    "closesAt",
    "lookAwaySeconds",
    "fullscreenGraceSeconds",
    "rulesNote",
}
# `MIN_DURATION_MIN` and `MAX_DURATION_MIN` in src/config.rs.
DURATION_BOUNDS = (10, 90)
# 0 gives no grace; the top is `MAX_FULLSCREEN_GRACE_SECONDS` in src/tasks/package.rs.
FULLSCREEN_GRACE_BOUNDS = (0, 30)
# Files a publish directory may hold besides each version's package.
SITE_FILES = {".nojekyll", "index.html", "CNAME", "README.md"}
VERSION_FILES = {"manifest.json", "tasks.enc", "index.html"}


def compact(value):
    return json.dumps(
        value, ensure_ascii=False, separators=(",", ":"), sort_keys=True
    ).encode("utf-8")


def metadata(set_id, version):
    identifier(set_id, "setId")
    if type(version) is not int or not 1 <= version <= 2147483647:
        raise ValueError("invalid setVersion")


def associated_data(set_id, version):
    metadata(set_id, version)
    return compact(["codetrial-task-set-v1", set_id, version])


def checked_pin(pin):
    if (
        not isinstance(pin, str)
        or len(pin) != DEFAULTS["pinDigits"]
        or not pin.isascii()
        or not pin.isdigit()
    ):
        raise ValueError(f"PIN must contain {DEFAULTS['pinDigits']} ASCII digits")
    return pin


def new_pin():
    """A PIN drawn from the operating system's secure random source, every
    one of its digits' values equally likely, leading zeros kept."""
    import secrets

    digits = DEFAULTS["pinDigits"]
    return f"{secrets.randbelow(10**digits):0{digits}d}"


def check_pin(directory, set_id, version, pin):
    """The package `pin` opens in the set version a build wrote under
    `directory`, or None when it opens nothing. The manifest and ciphertext
    are checked first, as CodeTrial checks them, so a damaged download is
    told apart from a wrong PIN."""
    from cryptography.exceptions import InvalidTag

    metadata(set_id, version)
    checked_pin(pin)
    base = Path(directory) / "sets" / set_id / str(version)
    manifest = read_json(base / "manifest.json")
    checked_manifest(manifest)
    ciphertext = (base / "tasks.enc").read_bytes()
    if manifest.get("setId") != set_id or manifest.get("setVersion") != version:
        raise ValueError(f"{base} holds another set version")
    try:
        return decrypt(ciphertext, manifest, pin)
    except InvalidTag:
        return None
    except ValueError as error:
        raise ValueError(f"{base / 'tasks.enc'}: {error}") from None


def derive_key(pin, set_id, version, salt):
    """The package key: PBKDF2-HMAC-SHA256 of the PIN, salted per version."""
    from cryptography.hazmat.primitives import hashes
    from cryptography.hazmat.primitives.kdf.pbkdf2 import PBKDF2HMAC

    metadata(set_id, version)
    return PBKDF2HMAC(
        algorithm=hashes.SHA256(),
        length=32,
        salt=compact(["codetrial-task-kdf-v1", set_id, version, salt]),
        iterations=DEFAULTS["kdfIterations"],
    ).derive(checked_pin(pin).encode("ascii"))


def validated_rules(raw):
    """The complete set rules: `task-set.json` over the defaults."""
    if raw is None:
        raw = {}
    if not isinstance(raw, dict) or not set(raw) <= RULE_KEYS:
        raise ValueError("task-set.json has unknown fields")
    rules = {
        "durationMin": DEFAULTS["durationMin"],
        "maxHintRungs": DEFAULTS["maxHintRungs"],
        "closesAt": None,
        "lookAwaySeconds": DEFAULTS["lookAwaySeconds"],
        "fullscreenGraceSeconds": DEFAULTS["fullscreenGraceSeconds"],
        "rulesNote": None,
        **raw,
    }
    low, high = DURATION_BOUNDS
    for key, bounds in (
        ("durationMin", (low, high)),
        ("maxHintRungs", (0, DEFAULTS["maxHintRungs"])),
        ("lookAwaySeconds", (5, 60)),
        ("fullscreenGraceSeconds", FULLSCREEN_GRACE_BOUNDS),
    ):
        value = rules[key]
        if type(value) is not int or not bounds[0] <= value <= bounds[1]:
            raise ValueError(f"{key} must be an integer in {bounds[0]}..{bounds[1]}")
    closes = rules["closesAt"]
    if closes is not None and not valid_close(closes):
        raise ValueError("closesAt must be an RFC 3339 UTC time ending in Z")
    note = rules["rulesNote"]
    if note is not None and (
        not isinstance(note, str)
        or not note.strip()
        or len(note.encode("utf-8")) > 1024
    ):
        raise ValueError("rulesNote must be nonblank text of at most 1024 bytes")
    return rules


def is_defense(package):
    return isinstance(package, dict) and "defense" in package


def task_titles(package):
    """Each task of a package by id, with the title a learner sees."""
    if is_defense(package):
        record = read_json(ROOT / "problem-bank/defense-task.json")
        return {DEFENSE_TASK: record["variant"]["title"]}
    return {task_id: row["title"] for task_id, row in package["variants"].items()}


def validated_defense(defense):
    """A defense set's course settings, held to the limits CodeTrial applies
    when it opens the package (src/tasks/defense.rs, `Config`)."""

    def integer(key, low, high):
        value = defense[key]
        if type(value) is not int or not low <= value <= high:
            raise ValueError(f"defense: {key} must be an integer {low}..{high}")

    def name(value):
        return isinstance(value, str) and DEFENSE_NAME.fullmatch(value)

    # `hints` alone may be left out: a defense without it allows none.
    if not isinstance(defense, dict) or set(defense) - {"hints"} != DEFENSE_FIELDS:
        raise ValueError(
            f"defense must have exactly: {', '.join(sorted(DEFENSE_FIELDS))},"
            " and optionally hints"
        )
    if defense["course"] != "ca2026-mycpu":
        raise ValueError("defense: course must be ca2026-mycpu")
    # The salt chooses every student's lines: one never shared with the live
    # defense's, which a learner holding the PIN could otherwise read.
    try:
        salt = base64.b64decode(defense["salt"], validate=True)
    except (TypeError, ValueError):
        raise ValueError("defense: salt is not standard base64") from None
    # CodeTrial's decoder refuses stray bits after the last byte; so does this.
    if base64.b64encode(salt).decode("ascii") != defense["salt"]:
        raise ValueError("defense: salt is not canonical base64")
    if not 16 <= len(salt) <= 64:
        raise ValueError("defense: salt must be 16 to 64 bytes")
    integer("lines", 1, 5)
    integer("specSeconds", 60, 3600)
    integer("modelSeconds", 60, 3600)
    integer("simSeconds", 5, 600)
    if "hints" in defense:
        integer("hints", 0, 3)
    tasks, bugs = defense["tasks"], defense["bugs"]
    if not isinstance(tasks, list) or not 1 <= len(tasks) <= 5:
        raise ValueError("defense: 1..5 tasks")
    if not isinstance(bugs, list) or not 1 <= len(bugs) <= 64:
        raise ValueError("defense: 1..64 bugs")
    for task in tasks:
        if (
            not isinstance(task, dict)
            or set(task) != {"dir", "project", "arch"}
            or not isinstance(task["dir"], str)
            or not DEFENSE_TASK_DIR.fullmatch(task["dir"])
            or not name(task["project"])
            or not name(task["arch"])
        ):
            raise ValueError(f"defense: task {task!r} is not valid")
    dirs = {task["dir"] for task in tasks}
    for bug in bugs:
        if (
            not isinstance(bug, dict)
            or set(bug) != {"task", "variant", "mutant", "rule", "exercise"}
            or not isinstance(bug["task"], str)
            or bug["task"] not in dirs
            or not name(bug["mutant"])
            or not (bug["variant"] is None or name(bug["variant"]))
            or not isinstance(bug["rule"], str)
            or not bug["rule"].strip()
            or len(bug["rule"].encode()) > 256
            or not (
                bug["exercise"] is None
                or isinstance(bug["exercise"], str)
                and DEFENSE_EXERCISE.fullmatch(bug["exercise"])
            )
        ):
            raise ValueError(f"defense: bug {bug!r} is not valid")
    return defense


def validate_package(package):
    # The limits CodeTrial applies when it opens the package; a lower one here
    # would only refuse what the learner's CodeTrial accepts. The header is
    # checked alike for a defense set and a bank of tasks.
    task_bytes, set_bytes = DEFAULTS["taskBytes"], DEFAULTS["setBytes"]
    defense = is_defense(package)
    if (
        not isinstance(package, dict)
        or set(package) != (DEFENSE_KEYS if defense else PACKAGE_KEYS)
        or type(package["packageVersion"]) is not int
        or package["packageVersion"] != 1
    ):
        raise ValueError(
            "invalid defense package schema"
            if defense
            else "invalid task package schema"
        )
    metadata(package["setId"], package["setVersion"])
    # A set built before sets had a fullscreen grace period stores no key for
    # it, and CodeTrial opens it with 0 (`Rules` in src/tasks/package.rs).
    stored = {"fullscreenGraceSeconds": 0, **package["rules"]}
    if validated_rules(stored) != stored:
        raise ValueError("package rules are not resolved")
    body = compact(package)
    if len(body) > set_bytes:
        raise ValueError("task set exceeds size limit")
    # A package changed in memory never went through `read_json`.
    parse_json(body)
    if defense:
        validated_defense(package["defense"])
        return {}, {}
    problems = package["problems"]
    if not isinstance(problems, list) or not problems:
        raise ValueError("empty task set")
    ids = [row.get("id") for row in problems if isinstance(row, dict)]
    if (
        len(ids) != len(problems)
        or any(
            not isinstance(value, str) or not TASK_ID.fullmatch(value) for value in ids
        )
        or len(set(ids)) != len(ids)
    ):
        raise ValueError("invalid or duplicate task ids")
    for key in ("judges", "variants"):
        if not isinstance(package[key], dict) or set(package[key]) != set(ids):
            raise ValueError(f"{key} must match task ids exactly")
    entries = {}
    for problem in problems:
        task_id = problem["id"]
        structural(problem, package["judges"][task_id], package["variants"][task_id])
        entries[task_id] = {
            **validated_variant(
                problem, package["judges"][task_id], package["variants"][task_id]
            ),
            "variant": package["variants"][task_id],
        }
        row = {
            "problem": problem,
            "judge": package["judges"][task_id],
            "variant": package["variants"][task_id],
            "sidecar": package["sidecars"].get(task_id)
            if isinstance(package["sidecars"], dict)
            else None,
        }
        if len(compact(row)) > task_bytes:
            raise ValueError("task exceeds size limit")
    # A task set holds some of the bank's problems, so a sequel or sibling
    # the lobby follows may name one the set does not carry.
    validated_problem_data(problems, lobby_links=False)
    sidecars = validated_sidecars(
        problems, package["judges"], package["variants"], package["sidecars"]
    )
    return entries, sidecars


def catalog_variants(variants):
    """A bank's variants as a package stores them: each without the fields only
    the catalog carries. Anything that is no object of objects is left for
    `validate_package` to refuse."""
    if not isinstance(variants, dict):
        return variants
    return {
        task_id: task_variant(variant) if isinstance(variant, dict) else variant
        for task_id, variant in variants.items()
    }


def load_bank(directory, set_id, version):
    directory = Path(directory)
    defense = (directory / "defense.json").exists()
    if defense and (directory / "problems.json").exists():
        raise ValueError(
            f"{directory} holds both defense.json and problems.json: a set"
            " is a defense or a bank of tasks, not both"
        )
    package = {
        "packageVersion": 1,
        "setId": set_id,
        "setVersion": version,
        "rules": validated_rules(
            read_json(directory / "task-set.json")
            if (directory / "task-set.json").exists()
            else None
        ),
    }
    if defense:
        package["defense"] = read_json(directory / "defense.json")
    else:
        package["problems"] = read_json(directory / "problems.json")
        package["judges"] = read_json(directory / "judges.json")
        # A local bank may be the catalog itself, whose variants carry fields
        # a package's schema has no place for; a received package stays strict.
        package["variants"] = catalog_variants(read_json(directory / "variants.json"))
        package["sidecars"] = (
            read_json(directory / "task-mode.json")
            if (directory / "task-mode.json").exists()
            else {}
        )
    validate_package(package)
    if not defense:
        # Only a bank being built is refused for a case below a stated bound;
        # see `validated_variants`.
        for problem in package["problems"]:
            check_judge_case_bounds(problem, package["judges"][problem["id"]])
    return package


def valid_close(text):
    """Whether `text` is a real UTC time in the one form the server parses."""
    from datetime import datetime

    # ASCII digits only: `\d` and `strptime` take other scripts' digits too.
    if not isinstance(text, str) or not re.fullmatch(
        r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z", text
    ):
        return False
    try:
        parsed = datetime.strptime(text, "%Y-%m-%dT%H:%M:%SZ")
    except ValueError:
        return False
    # The server counts in seconds since 1970 and refuses anything earlier.
    return parsed.year >= 1970


def validated_task(package, task_id):
    """The validated entry and sidecar of one task in `package`, with the
    hint maximum the set's rules lower it to, as the server applies it."""
    if is_defense(package):
        raise ValueError(
            "a defense set poses CodeTrial's own defense task: there is no bank"
            " task to preview or render"
        )
    entries, sidecars = validate_package(package)
    if task_id not in entries:
        raise ValueError("unknown task")
    sidecar = dict(sidecars[task_id])
    ceiling = (package.get("rules") or {}).get("maxHintRungs")
    if ceiling is not None:
        sidecar["maxHintRungs"] = min(sidecar["maxHintRungs"], ceiling)
    return entries[task_id], sidecar


def render_prompt(package, task_id, language=None):
    """The prompt an attempt in `language`, by default the task's first,
    starts with: the starter it opens on is the code Jim is first shown."""
    entry, sidecar = validated_task(package, task_id)
    language = language or task_languages(sidecar)[0]
    if language not in task_languages(sidecar):
        raise ValueError("language is not one of the task's")
    variant = entry["variant"]
    values = {
        "title": variant["title"],
        "language": language,
        "target": "",
        "phase": "ready",
    }
    instructor = VARIABLE.sub(
        lambda match: values[match.group(1)], sidecar["interactionPrompt"]
    )
    # The live projection without its hints, which are served one at a time:
    # only their count, and only the targets marked in this language.
    public = {
        "title": variant["title"],
        "brief": variant["brief"],
        "contract": variant["contract"],
        "clarifications": variant["clarifications"],
        "language": language,
        "completionTargets": [
            target
            for target in sidecar["completionTargets"]
            if target["language"] == language
        ],
        "understandingChecks": sidecar["understandingChecks"],
        "hintRungsMax": sidecar["maxHintRungs"],
    }
    template = (ROOT / "problem-bank/task-prompt.txt").read_text()
    starter = entry["problem"]["starterCode"][language]
    substitutions = {
        "phase": "ready",
        "language": language,
        "instructorPrompt": instructor,
        "publicProjection": compact(public).decode(),
        "code": json.dumps(starter, ensure_ascii=False),
    }
    return VARIABLE.sub(lambda match: substitutions[match.group(1)], template)


def preview(package, task_id):
    """The task as CodeTrial sends it to the learner's page: the starters of
    the task's languages only, its public cases with the variant's names, and
    the required cases as indexes into them."""
    entry, sidecar = validated_task(package, task_id)
    variant = entry["variant"]
    languages = task_languages(sidecar)
    labels = [case["label"] for case in package["judges"][task_id]["cases"]]
    return {
        "title": variant["title"],
        "brief": variant["brief"],
        "contract": variant["contract"],
        "languages": languages,
        "starterCode": {
            language: entry["problem"]["starterCode"][language]
            for language in languages
        },
        **(
            {"optimization": sidecar["optimization"]}
            if "optimization" in sidecar
            else {}
        ),
        **({"explainers": sidecar["explainers"]} if "explainers" in sidecar else {}),
        "publicCases": entry["judge"],
        "requiredCases": [labels.index(label) for label in sidecar["requiredCases"]],
        "completionTargets": sidecar["completionTargets"],
        "understandingChecks": sidecar["understandingChecks"],
        "rules": package["rules"],
    }


def encrypt(package, pin):
    """`tasks.enc` and its manifest, keyed by `pin` under a fresh salt."""
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM

    validate_package(package)
    salt = base64.b64encode(os.urandom(16)).decode("ascii")
    key = derive_key(pin, package["setId"], package["setVersion"], salt)
    nonce = os.urandom(12)
    ciphertext = nonce + AESGCM(key).encrypt(
        nonce,
        compact(package),
        associated_data(package["setId"], package["setVersion"]),
    )
    manifest = {
        "packageVersion": 1,
        "setId": package["setId"],
        "setVersion": package["setVersion"],
        "salt": salt,
        "ciphertextSha256": hashlib.sha256(ciphertext).hexdigest(),
        "ciphertextBytes": len(ciphertext),
    }
    return ciphertext, manifest


def checked_manifest(manifest):
    if (
        not isinstance(manifest, dict)
        or set(manifest) != MANIFEST_KEYS
        or type(manifest["packageVersion"]) is not int
        or manifest["packageVersion"] != 1
        or type(manifest["ciphertextBytes"]) is not int
        or not 28 <= manifest["ciphertextBytes"] <= DEFAULTS["setBytes"] + 28
        or not isinstance(manifest["ciphertextSha256"], str)
        or not re.fullmatch(r"[0-9a-f]{64}", manifest["ciphertextSha256"])
        or not isinstance(manifest["salt"], str)
        or len(base64.b64decode(manifest["salt"], validate=True)) != 16
    ):
        raise ValueError("invalid manifest schema")
    metadata(manifest["setId"], manifest["setVersion"])
    return manifest


def decrypt(ciphertext, manifest, pin):
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM

    checked_manifest(manifest)
    if (
        manifest["ciphertextBytes"] != len(ciphertext)
        or not 28 <= len(ciphertext) <= DEFAULTS["setBytes"] + 28
    ):
        raise ValueError("invalid ciphertext size")
    if not hmac.compare_digest(
        hashlib.sha256(ciphertext).hexdigest(), manifest["ciphertextSha256"]
    ):
        raise ValueError("ciphertext hash mismatch")
    key = derive_key(pin, manifest["setId"], manifest["setVersion"], manifest["salt"])
    plaintext = AESGCM(key).decrypt(
        ciphertext[:12],
        ciphertext[12:],
        associated_data(manifest["setId"], manifest["setVersion"]),
    )
    package = parse_json(plaintext)
    validate_package(package)
    if (
        package["setId"] != manifest["setId"]
        or package["setVersion"] != manifest["setVersion"]
    ):
        raise ValueError("authenticated metadata mismatch")
    return package


def site_base(site):
    """The HTTPS base URL `sets/` lives under, without a trailing slash."""
    from urllib.parse import urlsplit

    refused = ValueError(
        "--site must be an https URL without credentials, query or fragment"
    )
    parts = urlsplit(site or "")
    try:
        # `urlsplit` checks a port only when asked for it; CodeTrial refuses a
        # bad one, so the links built from this must not carry one either.
        parts.port
    except ValueError:
        raise refused from None
    # An empty query or fragment, a bare `?` or `#`, is still one to
    # CodeTrial, though `urlsplit` reads it as none.
    if (
        parts.scheme != "https"
        or not parts.hostname
        or parts.username
        or parts.password
        or "?" in site
        or "#" in site
    ):
        raise refused
    return site.rstrip("/")


def assignment_link(site, set_id, task_id, version):
    from urllib.parse import quote, urlencode

    query = urlencode({"site": site, "version": version})
    return f"http://localhost:3000/t/{quote(set_id)}/{quote(task_id)}?{query}"


def rules_in_words(rules):
    """The set's rules as the landing page and the learner read them."""
    lines = [
        f"You have {rules['durationMin']} minutes once you press Start.",
        (
            "Stay in fullscreen for the whole attempt. If you leave it, Escape"
            f" included, you have {rules['fullscreenGraceSeconds']} seconds to"
            f" return, {DEFAULTS['fullscreenReturns']} times at most; otherwise"
            " the attempt ends and is marked invalid."
            if rules["fullscreenGraceSeconds"] > 0
            else "Stay in fullscreen for the whole attempt: leaving it, Escape"
            " included, ends the attempt at once and marks it invalid."
        ),
        "Keep this page visible: switching to another tab or window, minimizing"
        " it or locking the screen ends the attempt at once and marks it invalid.",
        "Keep your face in front of the camera. Looking away or down, or"
        f" leaving the frame, for more than {rules['lookAwaySeconds']} seconds"
        " in a row ends the attempt and marks it invalid; a glance at the"
        " keyboard is fine. A countdown and a sound warn you first.",
        "Use the calculator inside the workspace instead of another app.",
        "Turn off notifications and keep your machine plugged in before you start.",
    ]
    if rules["closesAt"]:
        lines.append(f"Attempts must start before {rules['closesAt']}.")
    if rules["rulesNote"]:
        lines.append(rules["rulesNote"])
    return lines


def version_page(package, site):
    from html import escape

    set_id, version = package["setId"], package["setVersion"]
    tasks = "\n".join(
        f"<li><strong>{escape(title)}</strong>: "
        f'<a href="{escape(link)}">Open in CodeTrial</a>'
        f"<br><code>{escape(link)}</code></li>"
        for task_id, title in sorted(task_titles(package).items())
        for link in [assignment_link(site, set_id, task_id, version)]
    )
    rules = "\n".join(
        f"<li>{escape(line)}</li>" for line in rules_in_words(package["rules"])
    )
    return f"""<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{escape(set_id)} version {version}</title></head><body>
<h1>{escape(set_id)}, version {version}</h1>
<h2>Before you start</h2>
<p>You need CodeTrial running on this computer, your own Gemini API key and
LiveKit credentials, a GitHub account, a microphone and a camera. Your
instructor gives you the PIN separately.</p>
<h2>Rules</h2>
<ul>
{rules}
</ul>
<h2>Tasks</h2>
<p>If a link does not open, start CodeTrial and open the address shown under
it. If CodeTrial is not on port 3000, change 3000 in the address to its
port.</p>
<ul>
{tasks}
</ul>
</body></html>
"""


def site_page(directory):
    from html import escape

    versions = sorted(
        (path.parent.parent.name, int(path.parent.name))
        for path in Path(directory).glob("sets/*/*/manifest.json")
    )
    items = "\n".join(
        f'<li><a href="sets/{escape(set_id)}/{version}/">'
        f"{escape(set_id)}, version {version}</a></li>"
        for set_id, version in versions
    )
    return f"""<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>CodeTrial assignments</title></head><body>
<h1>CodeTrial assignments</h1>
<ul>
{items}
</ul>
</body></html>
"""


def check_output(output, set_id, version):
    """Refuses an output a build of `set_id` version `version` could not
    finish in: one holding anything `publish_scan` refuses, or that version
    already. A build checks it before asking for the PIN."""
    output = Path(output)
    if (output / "sets" / set_id / str(version)).exists():
        raise ValueError(
            f"{output} already holds version {version} of {set_id}; a built"
            " version is never overwritten"
        )
    if output.exists():
        scanned_packages(output)


def build_package(package, pin, site, output):
    """Encrypt, prove the round trip, write and scan one version of a package
    `load_bank` has already loaded and validated, so a caller can check it
    before asking for the PIN and report on exactly what was built. A build
    that fails leaves the output as it found it, and one that is killed leaves
    either no version or a whole one."""
    site = site_base(site)
    set_id, version = package["setId"], package["setVersion"]
    output = Path(output)
    check_output(output, set_id, version)
    ciphertext, manifest = encrypt(package, pin)
    if decrypt(ciphertext, manifest, pin) != package:
        raise RuntimeError("encrypted package did not decrypt to its source")
    sets = output / "sets"
    directory = sets / set_id / str(version)
    created = [path for path in (output, sets, sets / set_id) if not path.exists()]
    site_files = {
        name: (output / name).read_bytes() if (output / name).exists() else None
        for name in (".nojekyll", "index.html")
    }

    # Beside the output, never in it: a build killed at any point leaves its
    # half-written files where neither the scan nor a publication finds them.
    beside = output.resolve()
    beside.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(
        prefix=f".{beside.name}-", dir=beside.parent
    ) as temporary:
        staging = Path(temporary)
        placed = False
        try:
            staged = staging / directory.relative_to(output)
            staged.mkdir(parents=True)
            (staged / "tasks.enc").write_bytes(ciphertext)
            write_json(staged / "manifest.json", manifest)
            (staged / "index.html").write_text(version_page(package, site))
            output.mkdir(exist_ok=True)

            # The topmost directory the output lacks arrives with the version
            # in it, since the scan refuses an empty `sets/` or set too.
            top = next(
                (path for path in (sets, sets / set_id) if not path.exists()),
                directory,
            )
            os.rename(staging / top.relative_to(output), top)
            placed = True
            (output / ".nojekyll").write_text("")
            (staging / "index.html").write_text(site_page(output))
            os.replace(staging / "index.html", output / "index.html")
            publish_scan(output)
        except BaseException:
            if placed:
                os.rename(directory, staging / "refused")
                for name, previous in site_files.items():
                    if previous is None:
                        (output / name).unlink(missing_ok=True)
                    else:
                        (output / name).write_bytes(previous)
            for path in reversed(created):
                # One never made, or that another build has filled since.
                with contextlib.suppress(OSError):
                    path.rmdir()
            raise
    return directory


def scanned_packages(directory):
    """The number of packages `directory` holds, refusing anything in it
    that is not public by design or that the layout does not name: a stray
    file or directory, an empty one, or a version without its package."""
    directory = Path(directory)
    manifests = []
    for path in directory.rglob("*"):
        relative = path.relative_to(directory)
        if path.is_symlink():
            raise ValueError("publish directory contains a symlink")
        if path.is_dir():
            # `sets`, a set, or one version of it, each holding something.
            if (
                relative.parts[0] != "sets"
                or len(relative.parts) > 3
                or not any(path.iterdir())
            ):
                raise ValueError(f"publish directory contains {relative}/")
            if len(relative.parts) == 3 and not (path / "manifest.json").is_file():
                raise ValueError(f"{relative} holds no package")
            continue
        if len(relative.parts) == 1:
            if path.name not in SITE_FILES:
                raise ValueError(f"publish directory contains {relative}")
        elif (
            len(relative.parts) != 4
            or relative.parts[0] != "sets"
            or path.name not in VERSION_FILES
        ):
            raise ValueError(f"publish directory contains {relative}")
        elif path.name == "manifest.json":
            manifests.append(path)
    for path in manifests:
        manifest = checked_manifest(read_json(path))
        expected = (
            directory
            / "sets"
            / manifest["setId"]
            / str(manifest["setVersion"])
            / "manifest.json"
        )
        if path != expected:
            raise ValueError("package outside versioned asset path")
        ciphertext = path.with_name("tasks.enc")
        if not ciphertext.is_file():
            raise ValueError("manifest without its ciphertext")
        data = ciphertext.read_bytes()
        if (
            len(data) != manifest["ciphertextBytes"]
            or not 28 <= len(data) <= DEFAULTS["setBytes"] + 28
            or hashlib.sha256(data).hexdigest() != manifest["ciphertextSha256"]
        ):
            raise ValueError("invalid published ciphertext")
    return len(manifests)


def publish_scan(directory):
    """Refuse anything in a publish directory that is not public by design,
    and one that holds no package."""
    count = scanned_packages(directory)
    if not count:
        raise ValueError("publish directory contains no package")
    return count
