def lengthOfLIS(nums):
    if type(nums) is not list:
        raise ValueError("invalid input type")
    if not 1 <= len(nums) <= 2500 or any(
        type(x) is not int or not -(10**4) <= x <= 10**4 for x in nums
    ):
        raise ValueError(f"outside the stated bounds: {nums}")
    # The small judge cases make a straightforward quadratic DP easy to audit.
    dp = [1] * len(nums)
    for i in range(len(nums)):
        for j in range(i):
            if nums[j] < nums[i]:
                dp[i] = max(dp[i], dp[j] + 1)
    return max(dp, default=0)
