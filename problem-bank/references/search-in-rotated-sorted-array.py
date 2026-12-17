def search(nums, target):
    if any(type(x) is not int or not -(2**31) <= x < 2**31 for x in nums):
        raise ValueError(
            f"nums holds a value that is not a 32-bit whole number: {nums}"
        )
    if type(target) is not int or not -(2**31) <= target < 2**31:
        raise ValueError(f"target is not a 32-bit whole number: {target!r}")
    # The contract promises a rotation of distinct ascending values; a case
    # outside it would fail a correct binary search, so it raises instead.
    pivot = nums.index(min(nums)) if nums else 0
    if nums[pivot:] + nums[:pivot] != sorted(set(nums)):
        raise ValueError(f"not a rotation of distinct ascending values: {nums}")
    return nums.index(target) if target in nums else -1
