import re


def simplifyPath(path):
    if not re.fullmatch(r"/[A-Za-z0-9._/]*", path):
        raise ValueError(f"not an absolute path of letters, digits, '.', '_': {path!r}")
    parts = []
    for part in path.split("/"):
        if part == "..":
            if parts:
                parts.pop()
        elif part not in ("", "."):
            parts.append(part)
    return "/" + "/".join(parts)
