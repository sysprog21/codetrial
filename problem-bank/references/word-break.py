def wordBreak(s, wordDict):
    if not wordDict:
        raise ValueError("wordDict is empty")
    for text in [s, *wordDict]:
        if not text or not all("a" <= ch <= "z" for ch in text):
            raise ValueError(f"not a nonempty lowercase word: {text!r}")
    # ends[i] is whether s[:i] splits into dictionary words.
    ends = [True] + [False] * len(s)
    for i in range(1, len(s) + 1):
        ends[i] = any(
            ends[i - len(w)] and s[i - len(w) : i] == w for w in wordDict if len(w) <= i
        )
    return ends[-1]
