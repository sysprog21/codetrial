def hammingWeight(n):
    if not 1 <= n < 2**31:
        raise ValueError(f"outside 1 <= n <= 2^31 - 1: {n}")
    return bin(n).count("1")
