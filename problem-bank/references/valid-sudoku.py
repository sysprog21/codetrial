def isValidSudoku(board):
    if len(board) != 9 or any(len(row) != 9 for row in board):
        raise ValueError(f"board is not 9 by 9: {board}")
    if any(cell not in ".123456789" or len(cell) != 1 for row in board for cell in row):
        raise ValueError(f"a cell is neither a digit 1 to 9 nor '.': {board}")
    seen = set()
    for r in range(9):
        for c in range(9):
            digit = board[r][c]
            if digit == ".":
                continue
            marks = {
                ("row", r, digit),
                ("col", c, digit),
                ("box", r // 3, c // 3, digit),
            }
            if marks & seen:
                return False
            seen |= marks
    return True
