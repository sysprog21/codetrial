def trailingZeroes(n):
    # A negative n never leaves the loop below, since -1 // 5 is -1; the
    # problem states 0 <= n <= 10^4.
    if not 0 <= n <= 10**4:
        raise ValueError(f"outside 0 <= n <= 10^4: {n!r}")
    zeros = 0
    while n:
        n //= 5
        zeros += n
    return zeros
