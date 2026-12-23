def climbStairs(n):
    # The problem states 1 <= n <= 45, and the answer for 46 no longer fits a
    # 32-bit int; a larger n would also keep this loop running for ages.
    if not 1 <= n <= 45:
        raise ValueError(f"outside 1 <= n <= 45: {n!r}")
    a, b = 1, 1
    for _ in range(n):
        a, b = b, a + b
    return a
