from math import isqrt


def mySqrt(x):
    if x < 0:
        raise ValueError(f"outside 0 <= x: {x}")
    return isqrt(x)
