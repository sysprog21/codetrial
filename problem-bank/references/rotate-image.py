def rotate(matrix):
    if any(
        type(x) is not int or not -(2**31) <= x < 2**31 for row in matrix for x in row
    ):
        raise ValueError(
            f"matrix holds a value that is not a 32-bit whole number: {matrix}"
        )
    # An in-place rotation needs a square matrix.
    if any(len(row) != len(matrix) for row in matrix):
        raise ValueError(f"matrix is not square: {matrix}")
    matrix[:] = [list(row) for row in zip(*matrix[::-1])]
