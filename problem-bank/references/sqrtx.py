from math import isqrt


def mySqrt(x):
    if not 0 <= x < 2**31:
        raise ValueError(f"outside 0 <= x <= 2^31 - 1: {x}")
    return isqrt(x)
