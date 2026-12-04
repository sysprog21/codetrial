def rob(nums):
    if not 1 <= len(nums) <= 100 or any(not 0 <= x <= 400 for x in nums):
        raise ValueError(f"outside the stated bounds: {nums}")
    prev2 = 0
    prev1 = 0
    for amount in nums:
        prev2, prev1 = prev1, max(prev1, prev2 + amount)
    return prev1
