def setZeroes(matrix):
    if not matrix or not matrix[0] or any(len(row) != len(matrix[0]) for row in matrix):
        raise ValueError(f"matrix is not a nonempty rectangle: {matrix}")
    rows = {r for r, row in enumerate(matrix) for x in row if x == 0}
    cols = {c for row in matrix for c, x in enumerate(row) if x == 0}
    for r, row in enumerate(matrix):
        for c in range(len(row)):
            if r in rows or c in cols:
                row[c] = 0
