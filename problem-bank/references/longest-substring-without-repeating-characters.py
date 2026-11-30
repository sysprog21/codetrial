def lengthOfLongestSubstring(s):
    if type(s) is not str:
        raise ValueError("invalid input type")
    if len(s) > 5 * 10**4:
        raise ValueError(f"s.length outside the contract: {len(s)}")
    if not all(" " <= ch <= "~" for ch in s):
        raise ValueError(f"not only printable ASCII: {s!r}")
    last_seen = {}
    left = 0
    best = 0
    for right, letter in enumerate(s):
        if letter in last_seen:
            left = max(left, last_seen[letter] + 1)
        last_seen[letter] = right
        best = max(best, right - left + 1)
    return best
