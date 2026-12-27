#!/usr/bin/env python3
import json
import os
import re
import sys

args = sys.argv[1:]
ISSUE_ACTIONS = ("view", "create", "edit", "comment", "close", "reopen")
if args[:1] == ["api"] and re.search(r"/issues/\d+/comments$", args[-1]):
    # The comments lookup is its own action, so a test can fail it alone.
    action = "comments"
elif args[:1] == ["api"] and "repos/sysprog21/codetrial/issues" in args:
    action = "api"
elif args[:1] == ["issue"] and args[1:2] and args[1] in ISSUE_ACTIONS:
    action = args[1]
else:
    action = None
with open(os.environ["GH_CALLS"], "a") as log:
    log.write(json.dumps(args) + "\n")
if action is None:
    # A call the stub does not model fails loudly, never as empty output.
    print(f"gh stub: unexpected call: {args}", file=sys.stderr)
    sys.exit(3)
if action == os.environ["FAIL_ACTION"]:
    sys.exit(1)
if "--slurp" in args and ("--jq" in args or "--template" in args):
    sys.exit("the `--slurp` option is not supported with `--jq` or `--template`")
if action in ("api", "comments"):
    print(os.environ["COMMENT_PAGES" if action == "comments" else "ISSUE_PAGES"])
if action == "view":
    print(os.environ["OLD_BODY"])
