def maxSubArray(nums):
    if not 1 <= len(nums) <= 10**5 or any(
        not -(10**4) <= x <= 10**4 for x in nums
    ):
        raise ValueError(f"outside the stated bounds: {nums}")
    best = current = nums[0]
    for value in nums[1:]:
        current = max(value, current + value)
        best = max(best, current)
    return best
