from collections import deque


def snakesAndLadders(board):
    if any(
        type(x) is not int or not -(2**31) <= x < 2**31 for row in board for x in row
    ):
        raise ValueError(
            f"board holds a value that is not a 32-bit whole number: {board}"
        )
    n = len(board)
    if n < 2 or any(len(row) != n for row in board):
        raise ValueError(f"board is not a square of side 2 or more: {board}")
    if any(x != -1 and not 1 <= x <= n * n for row in board for x in row):
        raise ValueError(f"a cell is neither -1 nor a square: {board}")

    def cell(square):
        row, col = divmod(square - 1, n)
        if row % 2:
            col = n - 1 - col
        return board[n - 1 - row][col]

    if cell(1) != -1 or cell(n * n) != -1:
        raise ValueError(f"square 1 or n^2 starts a snake or ladder: {board}")

    turns = {1: 0}
    queue = deque([1])
    while queue:
        square = queue.popleft()
        if square == n * n:
            return turns[square]
        for nxt in range(square + 1, min(square + 6, n * n) + 1):
            if cell(nxt) != -1:
                nxt = cell(nxt)
            if nxt not in turns:
                turns[nxt] = turns[square] + 1
                queue.append(nxt)
    return -1
