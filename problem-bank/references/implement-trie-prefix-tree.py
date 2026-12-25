def lowercase(text):
    if (
        type(text) is not str
        or not 1 <= len(text) <= 2000
        or not all("a" <= ch <= "z" for ch in text)
    ):
        raise ValueError(f"not a lowercase word of 1 to 2000 letters: {text!r}")


class Trie:
    def __init__(self):
        # A node maps each next letter to its child; the key "" marks a word end.
        self.root = {}

    def insert(self, word):
        lowercase(word)
        node = self.root
        for ch in word:
            node = node.setdefault(ch, {})
        node[""] = True

    def search(self, word):
        node = self.find(word)
        return node is not None and "" in node

    def startsWith(self, prefix):
        return self.find(prefix) is not None

    def find(self, text):
        lowercase(text)
        node = self.root
        for ch in text:
            node = node.get(ch)
            if node is None:
                return None
        return node
