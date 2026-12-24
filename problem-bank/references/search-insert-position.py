def searchInsert(nums, target):
    # A case outside the contract would fail a correct binary search.
    if any(a >= b for a, b in zip(nums, nums[1:])):
        raise ValueError(f"nums is not strictly increasing: {nums}")
    return sum(x < target for x in nums)
