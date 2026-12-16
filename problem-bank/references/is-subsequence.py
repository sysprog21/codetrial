def isSubsequence(s, t):
    if type(s) is not str or type(t) is not str:
        raise ValueError("invalid input type")
    if len(s) > 100 or len(t) > 10**4 or any(
        not "a" <= char <= "z" for char in s + t
    ):
        raise ValueError(f"outside the stated string constraints: {s!r}, {t!r}")
    matched = 0
    for letter in t:
        if matched < len(s) and s[matched] == letter:
            matched += 1
    return matched == len(s)
