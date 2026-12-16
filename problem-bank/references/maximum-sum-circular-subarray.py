def maxSubarraySumCircular(nums):
    if type(nums) is not list:
        raise ValueError("invalid input type")
    if not 1 <= len(nums) <= 3 * 10**4 or any(
        type(x) is not int or not -(3 * 10**4) <= x <= 3 * 10**4 for x in nums
    ):
        raise ValueError(f"outside the stated bounds: {nums}")
    max_current = min_current = max_best = min_best = nums[0]
    for value in nums[1:]:
        max_current = max(value, max_current + value)
        min_current = min(value, min_current + value)
        max_best = max(max_best, max_current)
        min_best = min(min_best, min_current)
    if max_best < 0:
        return max_best
    return max(max_best, sum(nums) - min_best)
