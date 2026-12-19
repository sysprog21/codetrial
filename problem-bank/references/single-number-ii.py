from collections import Counter


def singleNumber(nums):
    if any(type(x) is not int or not -(2**31) <= x < 2**31 for x in nums):
        raise ValueError(
            f"nums holds a value that is not a 32-bit whole number: {nums}"
        )
    # A correct candidate may count each of 32 bits modulo 3, which needs
    # exactly this shape and 32-bit values.
    counts = sorted(Counter(nums).values())
    if counts[:1] != [1] or any(n != 3 for n in counts[1:]):
        raise ValueError(f"not one value once and the rest three times: {nums}")
    if any(not -(2**31) <= x < 2**31 for x in nums):
        raise ValueError(f"a value leaves 32 bits: {nums}")
    return next(x for x, n in Counter(nums).items() if n == 1)
