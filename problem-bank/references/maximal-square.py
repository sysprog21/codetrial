def maximalSquare(matrix):
    if type(matrix) is not list:
        raise ValueError("invalid input type")
    if (
        not 1 <= len(matrix) <= 300
        or any(type(row) is not list for row in matrix)
        or not 1 <= len(matrix[0]) <= 300
    ):
        raise ValueError(f"outside 1 to 300 rows and columns: {matrix}")
    if any(len(row) != len(matrix[0]) for row in matrix):
        raise ValueError(f"matrix is not rectangular: {matrix}")
    dp = [0] * (len(matrix[0]) + 1)
    longest_side = 0
    for row in matrix:
        diagonal = 0
        for col, cell in enumerate(row, start=1):
            previous = dp[col]
            if cell not in ("0", "1"):
                raise ValueError(f"not a 0 or 1 cell: {cell!r}")
            if cell == "1":
                dp[col] = 1 + min(dp[col], dp[col - 1], diagonal)
                longest_side = max(longest_side, dp[col])
            else:
                dp[col] = 0
            diagonal = previous
    return longest_side * longest_side
