def hammingWeight(n):
    if type(n) is not int or not -(2**31) <= n < 2**31:
        raise ValueError(f"n is not a 32-bit whole number: {n!r}")
    if not 1 <= n < 2**31:
        raise ValueError(f"outside 1 <= n <= 2^31 - 1: {n}")
    return bin(n).count("1")
