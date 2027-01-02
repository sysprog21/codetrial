def reverseBits(n):
    if n < 0:
        raise ValueError(f"outside 0 <= n: {n}")
    reversed_n = int(f"{n:032b}"[::-1], 2)
    if reversed_n >= 2**31:
        raise ValueError(f"reversed value does not fit a signed 32-bit int: {n}")
    return reversed_n
