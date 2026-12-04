def lengthOfLongestSubstring(s):
    if len(s) > 5 * 10**4:
        raise ValueError(f"s.length outside the contract: {len(s)}")
    last_seen = {}
    left = 0
    best = 0
    for right, letter in enumerate(s):
        if letter in last_seen:
            left = max(left, last_seen[letter] + 1)
        last_seen[letter] = right
        best = max(best, right - left + 1)
    return best
