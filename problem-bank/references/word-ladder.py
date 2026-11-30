from collections import deque
from string import ascii_lowercase


def ladderLength(beginWord, endWord, wordList):
    for word in [beginWord, endWord, *wordList]:
        if len(word) != len(beginWord) or not all("a" <= ch <= "z" for ch in word):
            raise ValueError(f"not lowercase of length {len(beginWord)}: {word!r}")
    words = set(wordList)
    if endWord not in words:
        return 0
    seen = {beginWord}
    queue = deque([(beginWord, 1)])
    while queue:
        word, length = queue.popleft()
        if word == endWord:
            return length
        # Every word one letter away, found by trying each letter in each place.
        for i in range(len(word)):
            for ch in ascii_lowercase:
                nxt = word[:i] + ch + word[i + 1 :]
                if nxt in words and nxt not in seen:
                    seen.add(nxt)
                    queue.append((nxt, length + 1))
    return 0
