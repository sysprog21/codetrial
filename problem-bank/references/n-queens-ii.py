from itertools import permutations


def totalNQueens(n):
    if not 1 <= n <= 9:
        raise ValueError(f"outside 1 <= n <= 9: {n}")
    return sum(
        len({r + c for r, c in enumerate(cols)}) == n
        and len({r - c for r, c in enumerate(cols)}) == n
        for cols in permutations(range(n))
    )
