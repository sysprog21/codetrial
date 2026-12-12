from collections import Counter


def majorityElement(nums):
    if type(nums) is not list:
        raise ValueError("invalid input type")
    if not 1 <= len(nums) <= 5 * 10**4:
        raise ValueError(f"nums.length outside the contract: {len(nums)}")
    if any(type(x) is not int or not -(10**9) <= x <= 10**9 for x in nums):
        raise ValueError(f"a value is outside -10^9 to 10^9: {nums}")
    value, count = Counter(nums).most_common(1)[0]
    if count <= len(nums) // 2:
        raise ValueError(f"no majority element: {nums}")
    return value
