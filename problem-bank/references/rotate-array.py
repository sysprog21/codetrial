def rotate(nums, k):
    # Python's % turns a negative k into a left rotation, which a candidate
    # in another language does not get, so it raises instead.
    if k < 0:
        raise ValueError(f"k is negative: {k}")
    if nums:
        k %= len(nums)
        nums[:] = nums[len(nums) - k :] + nums[: len(nums) - k]
