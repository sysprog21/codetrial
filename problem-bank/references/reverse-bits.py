def reverseBits(n):
    if type(n) is not int or not -(2**31) <= n < 2**31:
        raise ValueError(f"n is not a 32-bit whole number: {n!r}")
    if not 0 <= n < 2**31:
        raise ValueError(f"outside 0 <= n <= 2^31 - 1: {n}")
    reversed_n = int(f"{n:032b}"[::-1], 2)
    if reversed_n >= 2**31:
        raise ValueError(f"reversed value does not fit a signed 32-bit int: {n}")
    return reversed_n
