def setZeroes(matrix):
    if any(
        type(x) is not int or not -(2**31) <= x < 2**31 for row in matrix for x in row
    ):
        raise ValueError(
            f"matrix holds a value that is not a 32-bit whole number: {matrix}"
        )
    if not matrix or not matrix[0] or any(len(row) != len(matrix[0]) for row in matrix):
        raise ValueError(f"matrix is not a nonempty rectangle: {matrix}")
    # A correct candidate in a language with 32-bit int could not hold it.
    if any(not -(2**31) <= x < 2**31 for row in matrix for x in row):
        raise ValueError(f"a cell leaves 32 bits: {matrix}")
    rows = {r for r, row in enumerate(matrix) for x in row if x == 0}
    cols = {c for row in matrix for c, x in enumerate(row) if x == 0}
    for r, row in enumerate(matrix):
        for c in range(len(row)):
            if r in rows or c in cols:
                row[c] = 0
