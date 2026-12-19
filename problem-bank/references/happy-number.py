def isHappy(n):
    if type(n) is not int or not -(2**31) <= n < 2**31:
        raise ValueError(f"n is not a 32-bit whole number: {n!r}")
    seen = set()
    while n != 1 and n not in seen:
        seen.add(n)
        n = sum(int(d) ** 2 for d in str(n))
    return n == 1
