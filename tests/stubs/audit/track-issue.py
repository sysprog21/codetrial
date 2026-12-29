#!/usr/bin/env python3
# Records what a workflow step passes to scripts/track-issue.sh, with the body
# file's text, since the step's temporary directory is gone when a test looks.
import json
import os
import sys

args = sys.argv[1:]
with open(args[1]) as body, open(os.environ["TRACK_CALLS"], "a") as log:
    log.write(json.dumps({"args": args, "body": body.read()}) + "\n")
sys.exit(int(os.environ["TRACK_STATUS"]))
