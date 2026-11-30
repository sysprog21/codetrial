from collections import Counter


def exist(board, word):
    if not board or not board[0] or any(len(row) != len(board[0]) for row in board):
        raise ValueError(f"board is not a nonempty rectangle: {board}")
    for text in [word, *(c for row in board for c in row)]:
        if not text or not all(ch.isascii() and ch.isalpha() for ch in text):
            raise ValueError(f"not English letters: {text!r}")
    if any(len(c) != 1 for row in board for c in row):
        raise ValueError(f"a tile is not one letter: {board}")
    rows, cols = len(board), len(board[0])
    # Without these two cuts, a 6 by 6 board of A and fourteen A then a B
    # walks every path for seconds. A letter the board lacks rules the word
    # out, and a path read backward is still a path, so the search starts
    # from the rarer end.
    tiles = Counter(c for row in board for c in row)
    if Counter(word) - tiles:
        return False
    if tiles[word[0]] > tiles[word[-1]]:
        word = word[::-1]
    # A false answer with both ends on common tiles still walks every path,
    # so walk also stops on a tile where word[i:] cannot be spelled even
    # with tiles reused. Allowing reuse only adds paths, so this never
    # rules out a real one.
    steps = ((1, 0), (-1, 0), (0, 1), (0, -1))
    reach = [set() for _ in word]
    reach[-1] = {
        (r, c) for r in range(rows) for c in range(cols) if board[r][c] == word[-1]
    }
    for i in range(len(word) - 2, -1, -1):
        reach[i] = {
            (r, c)
            for r in range(rows)
            for c in range(cols)
            if board[r][c] == word[i]
            and any((r + dr, c + dc) in reach[i + 1] for dr, dc in steps)
        }

    def walk(r, c, i, used):
        if i == len(word):
            return True
        if (r, c) not in reach[i] or (r, c) in used:
            return False
        used.add((r, c))
        found = any(walk(r + dr, c + dc, i + 1, used) for dr, dc in steps)
        used.discard((r, c))
        return found

    return any(walk(r, c, 0, set()) for r in range(rows) for c in range(cols))
