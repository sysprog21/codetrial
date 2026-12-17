from itertools import accumulate


def trap(height):
    if any(type(x) is not int or not -(2**31) <= x < 2**31 for x in height):
        raise ValueError(
            f"height holds a value that is not a 32-bit whole number: {height}"
        )
    # These bounds keep the water under 2^31, which the C, C++ and Java
    # starters return as int.
    if len(height) > 2 * 10**4 or any(not 0 <= h <= 10**5 for h in height):
        raise ValueError(f"outside 0 <= height[i] <= 10^5 or 2 * 10^4 bars: {height}")
    left = list(accumulate(height, max))
    right = list(accumulate(reversed(height), max))[::-1]
    return sum(min(a, b) - h for a, b, h in zip(left, right, height))
