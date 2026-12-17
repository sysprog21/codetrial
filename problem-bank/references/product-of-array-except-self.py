from math import prod


def productExceptSelf(nums):
    if any(type(x) is not int or not -(2**31) <= x < 2**31 for x in nums):
        raise ValueError(
            f"nums holds a value that is not a 32-bit whole number: {nums}"
        )
    # A correct candidate in a language with 32-bit int would overflow.
    for side in (nums, nums[::-1]):
        if any(not -(2**31) <= prod(side[:i]) < 2**31 for i in range(len(side) + 1)):
            raise ValueError(f"a prefix or suffix product leaves 32 bits: {nums}")
    return [prod(nums[:i] + nums[i + 1 :]) for i in range(len(nums))]
