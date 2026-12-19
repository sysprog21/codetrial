def rotate(nums, k):
    if any(type(x) is not int or not -(2**31) <= x < 2**31 for x in nums):
        raise ValueError(
            f"nums holds a value that is not a 32-bit whole number: {nums}"
        )
    if type(k) is not int or not -(2**31) <= k < 2**31:
        raise ValueError(f"k is not a 32-bit whole number: {k!r}")
    # Python's % turns a negative k into a left rotation, which a candidate
    # in another language does not get, so it raises instead.
    if k < 0:
        raise ValueError(f"k is negative: {k}")
    if nums:
        k %= len(nums)
        nums[:] = nums[len(nums) - k :] + nums[: len(nums) - k]
