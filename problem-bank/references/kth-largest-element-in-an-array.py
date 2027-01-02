def findKthLargest(nums, k):
    if not 1 <= k <= len(nums) <= 10**5:
        raise ValueError(f"invalid k or length: {k}, {len(nums)}")
    if any(not -(10**4) <= x <= 10**4 for x in nums):
        raise ValueError(f"outside the stated bounds: {nums}")
    return sorted(nums, reverse=True)[k - 1]
