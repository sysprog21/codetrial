def searchInsert(nums, target):
    # A case outside the contract would fail a correct binary search.
    if any(a >= b for a, b in zip(nums, nums[1:])):
        raise ValueError(f"nums is not strictly increasing: {nums}")
    if any(not -(2**31) <= x < 2**31 for x in [*nums, target]):
        raise ValueError(f"a value leaves 32 bits: {nums}, {target}")
    return sum(x < target for x in nums)
