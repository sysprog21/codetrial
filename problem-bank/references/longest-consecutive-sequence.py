def longestConsecutive(nums):
    if type(nums) is not list:
        raise ValueError("invalid input type")
    if len(nums) > 10**5:
        raise ValueError(f"nums.length outside the contract: {len(nums)}")
    if any(type(x) is not int or not -(10**9) <= x <= 10**9 for x in nums):
        raise ValueError(f"a value is outside -10^9 to 10^9: {nums}")
    values = set(nums)
    longest = 0
    for value in values:
        if value - 1 not in values:
            length = 1
            while value + length in values:
                length += 1
            longest = max(longest, length)
    return longest
