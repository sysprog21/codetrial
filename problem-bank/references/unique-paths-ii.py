def uniquePathsWithObstacles(obstacleGrid):
    if any(
        type(x) is not int or not -(2**31) <= x < 2**31
        for row in obstacleGrid
        for x in row
    ):
        raise ValueError(
            f"obstacleGrid holds a value that is not a 32-bit whole number: {obstacleGrid}"
        )
    rows, cols = len(obstacleGrid), len(obstacleGrid[0]) if obstacleGrid else 0
    if not cols or any(len(row) != cols for row in obstacleGrid):
        raise ValueError(f"grid is not a nonempty rectangle: {obstacleGrid}")
    if any(cell not in (0, 1) for row in obstacleGrid for cell in row):
        raise ValueError(f"grid holds a cell other than 0 or 1: {obstacleGrid}")
    paths = [[0] * cols for _ in range(rows)]
    for r in range(rows):
        for c in range(cols):
            if obstacleGrid[r][c]:
                continue
            if r == c == 0:
                paths[r][c] = 1
            else:
                paths[r][c] = (paths[r - 1][c] if r else 0) + (
                    paths[r][c - 1] if c else 0
                )
    # The variant promises a count within a signed 32-bit integer, which the
    # C, C++ and Java starters return as int.
    if paths[-1][-1] >= 2**31:
        raise ValueError(f"the count leaves 32 bits: {paths[-1][-1]}")
    return paths[-1][-1]
