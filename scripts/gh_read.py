"""How ready-label.py and scope-label.py read a repository through gh."""

import json
import os
import subprocess
import sys
import time

# Seconds between tries of a failed read; the tests set it to 0.
PAUSE = float(os.environ.get("GH_READ_PAUSE", "5"))


def gh(*args):
    return subprocess.run(["gh", *args], capture_output=True, text=True, check=False)


def read(*args):
    """gh's answer to a read, tried three times: a query this heavy meets a 502
    now and then, and a scheduled run that fails mails whoever last changed
    the cron. A refused token or a bad query still fails on the third try."""
    for attempt in range(3):
        if attempt:
            time.sleep(PAUSE)
        result = gh(*args)
        if result.returncode == 0:
            break
    return result


def repositories(repo, query, *fields):
    """The repository object of each page QUERY's --paginate answers for REPO,
    or None when the read fails."""
    owner, name = repo.split("/", 1)
    names = ("-F", f"owner={owner}", "-F", f"name={name}")
    result = read(
        "api", "graphql", "--paginate", *names, *fields, "-f", f"query={query}"
    )
    if result.returncode != 0:
        sys.stderr.write(result.stderr)
        return None
    # --paginate prints the documents back to back, one per page.
    decoder, text = json.JSONDecoder(), result.stdout.strip()
    pages, at = [], 0
    while at < len(text):
        page, at = decoder.raw_decode(text, at)
        pages.append(page["data"]["repository"])
        while text[at : at + 1].isspace():
            at += 1
    return pages
