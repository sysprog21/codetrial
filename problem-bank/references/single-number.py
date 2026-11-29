from collections import Counter


def singleNumber(nums):
    # A correct candidate may XOR every value, which needs exactly this shape.
    counts = sorted(Counter(nums).values())
    if counts[:1] != [1] or any(n != 2 for n in counts[1:]):
        raise ValueError(f"not one value once and the rest twice: {nums}")
    if any(not -(2**31) <= x < 2**31 for x in nums):
        raise ValueError(f"a value leaves 32 bits: {nums}")
    return next(x for x, n in Counter(nums).items() if n == 1)
