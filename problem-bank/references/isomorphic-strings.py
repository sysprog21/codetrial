def isIsomorphic(s, t):
    if type(s) is not str or type(t) is not str:
        raise ValueError("invalid input type")
    if len(s) != len(t):
        raise ValueError(f"lengths differ: {s!r}, {t!r}")
    if not 1 <= len(s) <= 5 * 10**4 or not (s + t).isascii() or "\x00" in s + t:
        raise ValueError(f"outside the stated string constraints: {s!r}, {t!r}")
    forward = {}
    reverse = {}
    for left, right in zip(s, t):
        if (left in forward and forward[left] != right) or (
            right in reverse and reverse[right] != left
        ):
            return False
        forward[left] = right
        reverse[right] = left
    return True
