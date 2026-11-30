def isValid(s):
    if not all(ch in "()[]{}" for ch in s):
        raise ValueError(f"not only delimiters: {s!r}")
    pairs = {")": "(", "]": "[", "}": "{"}
    stack = []
    for ch in s:
        if ch in pairs:
            if not stack or stack.pop() != pairs[ch]:
                return False
        else:
            stack.append(ch)
    return not stack
