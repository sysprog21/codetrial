def minimumTotal(triangle):
    if any(
        type(x) is not int or not -(2**31) <= x < 2**31 for row in triangle for x in row
    ):
        raise ValueError(
            f"triangle holds a value that is not a 32-bit whole number: {triangle}"
        )
    if not triangle or any(len(row) != i + 1 for i, row in enumerate(triangle)):
        raise ValueError(f"row i does not hold i + 1 entries: {triangle}")
    # These bounds keep every path sum within 32 bits, which the C, C++ and
    # Java starters hold in int.
    if len(triangle) > 200 or any(
        not -(10**4) <= x <= 10**4 for row in triangle for x in row
    ):
        raise ValueError(
            f"outside 200 rows or -10^4 <= triangle[i][j] <= 10^4: {triangle}"
        )
    best = triangle[-1][:]
    for row in reversed(triangle[:-1]):
        best = [x + min(best[i], best[i + 1]) for i, x in enumerate(row)]
    return best[0]
