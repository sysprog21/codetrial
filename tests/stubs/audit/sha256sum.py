#!/usr/bin/env python3
# The digest of standard input as GNU sha256sum prints it, for a host such as
# macOS that ships shasum but not sha256sum.
import hashlib
import sys

if sys.argv[1:]:
    print(f"sha256sum stub: unexpected arguments: {sys.argv[1:]}", file=sys.stderr)
    sys.exit(3)
print(f"{hashlib.sha256(sys.stdin.buffer.read()).hexdigest()}  -")
