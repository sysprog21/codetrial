from math import isqrt


def mySqrt(x):
    if type(x) is not int or not -(2**31) <= x < 2**31:
        raise ValueError(f"x is not a 32-bit whole number: {x!r}")
    if not 0 <= x < 2**31:
        raise ValueError(f"outside 0 <= x <= 2^31 - 1: {x}")
    return isqrt(x)
