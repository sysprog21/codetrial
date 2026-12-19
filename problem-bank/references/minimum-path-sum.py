def minPathSum(grid):
    if any(
        type(x) is not int or not -(2**31) <= x < 2**31 for row in grid for x in row
    ):
        raise ValueError(
            f"grid holds a value that is not a 32-bit whole number: {grid}"
        )
    if not grid or not grid[0] or any(len(row) != len(grid[0]) for row in grid):
        raise ValueError(f"grid is not a nonempty rectangle: {grid}")
    rows, cols = len(grid), len(grid[0])
    best = [[0] * cols for _ in range(rows)]
    for r in range(rows):
        for c in range(cols):
            before = [best[r - 1][c]] if r else []
            before += [best[r][c - 1]] if c else []
            best[r][c] = grid[r][c] + (min(before) if before else 0)
    return best[-1][-1]
