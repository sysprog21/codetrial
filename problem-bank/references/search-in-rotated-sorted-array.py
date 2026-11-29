def search(nums, target):
    # The contract promises a rotation of distinct ascending values; a case
    # outside it would fail a correct binary search, so it raises instead.
    pivot = nums.index(min(nums)) if nums else 0
    if nums[pivot:] + nums[:pivot] != sorted(set(nums)):
        raise ValueError(f"not a rotation of distinct ascending values: {nums}")
    return nums.index(target) if target in nums else -1
