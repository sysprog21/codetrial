def hammingWeight(n):
    if n < 1:
        raise ValueError(f"outside 1 <= n: {n}")
    return bin(n).count("1")
