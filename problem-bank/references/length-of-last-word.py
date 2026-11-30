def lengthOfLastWord(s):
    if type(s) is not str:
        raise ValueError("invalid input type")
    if not 1 <= len(s) <= 10**4 or any(
        char != " " and not ("a" <= char <= "z" or "A" <= char <= "Z")
        for char in s
    ):
        raise ValueError(f"outside the stated string constraints: {s!r}")
    words = s.split()
    if not words:
        raise ValueError(f"no word, outside the stated contract: {s!r}")
    return len(words[-1])
