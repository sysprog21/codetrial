def checked(text, letters):
    if (
        type(text) is not str
        or not 1 <= len(text) <= 25
        or not all("a" <= ch <= "z" or ch in letters for ch in text)
    ):
        raise ValueError(f"not 1 to 25 lowercase letters: {text!r}")


class WordDictionary:
    def __init__(self):
        # A node maps each next letter to its child; the key "" marks a word end.
        self.root = {}

    def addWord(self, word):
        checked(word, "")
        node = self.root
        for ch in word:
            node = node.setdefault(ch, {})
        node[""] = True

    def search(self, word):
        checked(word, ".")
        nodes = [self.root]
        for ch in word:
            nodes = [
                child
                for node in nodes
                for letter, child in node.items()
                if letter and (ch == "." or ch == letter)
            ]
        return any("" in node for node in nodes)
