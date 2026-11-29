from collections import Counter


def canConstruct(ransomNote, magazine):
    # A correct candidate may count with a 26-slot array.
    for text in (ransomNote, magazine):
        if not all("a" <= ch <= "z" for ch in text):
            raise ValueError(f"not only lowercase letters: {text!r}")
    return not Counter(ransomNote) - Counter(magazine)
