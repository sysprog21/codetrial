def climbStairs(n):
    if type(n) is not int or not -(2**31) <= n < 2**31:
        raise ValueError(f"n is not a 32-bit whole number: {n!r}")
    a, b = 1, 1
    for _ in range(n):
        a, b = b, a + b
    return a
