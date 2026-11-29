def numIslands(grid):
    if not grid or not grid[0] or any(len(row) != len(grid[0]) for row in grid):
        raise ValueError(f"grid is not a nonempty rectangle: {grid}")
    if any(cell not in ("0", "1") for row in grid for cell in row):
        raise ValueError(f"grid holds a cell other than '0' or '1': {grid}")
    rows, cols = len(grid), len(grid[0])
    seen = set()
    islands = 0
    for r in range(rows):
        for c in range(cols):
            if grid[r][c] != "1" or (r, c) in seen:
                continue
            islands += 1
            stack = [(r, c)]
            seen.add((r, c))
            while stack:
                i, j = stack.pop()
                for x, y in ((i + 1, j), (i - 1, j), (i, j + 1), (i, j - 1)):
                    if (
                        0 <= x < rows
                        and 0 <= y < cols
                        and grid[x][y] == "1"
                        and (x, y) not in seen
                    ):
                        seen.add((x, y))
                        stack.append((x, y))
    return islands
