def solve(board):
    if not board or not board[0] or any(len(row) != len(board[0]) for row in board):
        raise ValueError(f"board is not a nonempty rectangle: {board}")
    if any(cell not in ("X", "O") for row in board for cell in row):
        raise ValueError(f"board holds a cell other than 'X' or 'O': {board}")
    rows, cols = len(board), len(board[0])
    # Every O that reaches the border stays; the rest are captured.
    stack = [
        (r, c)
        for r in range(rows)
        for c in range(cols)
        if board[r][c] == "O" and (r in (0, rows - 1) or c in (0, cols - 1))
    ]
    safe = set(stack)
    while stack:
        r, c = stack.pop()
        for i, j in ((r + 1, c), (r - 1, c), (r, c + 1), (r, c - 1)):
            if (
                0 <= i < rows
                and 0 <= j < cols
                and board[i][j] == "O"
                and (i, j) not in safe
            ):
                safe.add((i, j))
                stack.append((i, j))
    for r in range(rows):
        for c in range(cols):
            if board[r][c] == "O" and (r, c) not in safe:
                board[r][c] = "X"
