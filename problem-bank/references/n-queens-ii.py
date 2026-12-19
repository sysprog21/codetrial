from itertools import permutations


def totalNQueens(n):
    if type(n) is not int or not -(2**31) <= n < 2**31:
        raise ValueError(f"n is not a 32-bit whole number: {n!r}")
    if not 1 <= n <= 9:
        raise ValueError(f"outside 1 <= n <= 9: {n}")
    return sum(
        len({r + c for r, c in enumerate(cols)}) == n
        and len({r - c for r, c in enumerate(cols)}) == n
        for cols in permutations(range(n))
    )
