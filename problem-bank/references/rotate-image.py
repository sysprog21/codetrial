def rotate(matrix):
    # An in-place rotation needs a square matrix.
    if any(len(row) != len(matrix) for row in matrix):
        raise ValueError(f"matrix is not square: {matrix}")
    matrix[:] = [list(row) for row in zip(*matrix[::-1])]
