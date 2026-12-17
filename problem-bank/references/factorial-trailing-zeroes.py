def trailingZeroes(n):
    if type(n) is not int or not -(2**31) <= n < 2**31:
        raise ValueError(f"n is not a 32-bit whole number: {n!r}")
    zeros = 0
    while n:
        n //= 5
        zeros += n
    return zeros
