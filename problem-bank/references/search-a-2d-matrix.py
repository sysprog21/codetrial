def searchMatrix(matrix, target):
    if any(
        type(x) is not int or not -(2**31) <= x < 2**31 for row in matrix for x in row
    ):
        raise ValueError(
            f"matrix holds a value that is not a 32-bit whole number: {matrix}"
        )
    if type(target) is not int or not -(2**31) <= target < 2**31:
        raise ValueError(f"target is not a 32-bit whole number: {target!r}")
    flat = [x for row in matrix for x in row]
    # A case outside the layout would fail a correct binary search.
    cols = len(matrix[0]) if matrix else 0
    if not cols or any(len(row) != cols for row in matrix):
        raise ValueError(f"matrix is not a nonempty rectangle: {matrix}")
    if any(a >= b for a, b in zip(flat, flat[1:])):
        raise ValueError(f"matrix is not strictly increasing: {matrix}")
    return target in flat
