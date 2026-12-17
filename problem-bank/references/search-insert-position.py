def searchInsert(nums, target):
    if any(type(x) is not int or not -(2**31) <= x < 2**31 for x in nums):
        raise ValueError(
            f"nums holds a value that is not a 32-bit whole number: {nums}"
        )
    if type(target) is not int or not -(2**31) <= target < 2**31:
        raise ValueError(f"target is not a 32-bit whole number: {target!r}")
    # A case outside the contract would fail a correct binary search.
    if any(a >= b for a, b in zip(nums, nums[1:])):
        raise ValueError(f"nums is not strictly increasing: {nums}")
    if any(not -(2**31) <= x < 2**31 for x in [*nums, target]):
        raise ValueError(f"a value leaves 32 bits: {nums}, {target}")
    return sum(x < target for x in nums)
