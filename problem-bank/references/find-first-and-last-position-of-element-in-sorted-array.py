from bisect import bisect_left, bisect_right


def searchRange(nums, target):
    if any(type(x) is not int or not -(2**31) <= x < 2**31 for x in nums):
        raise ValueError(
            f"nums holds a value that is not a 32-bit whole number: {nums}"
        )
    if type(target) is not int or not -(2**31) <= target < 2**31:
        raise ValueError(f"target is not a 32-bit whole number: {target!r}")
    first = bisect_left(nums, target)
    if first == len(nums) or nums[first] != target:
        return [-1, -1]
    return [first, bisect_right(nums, target) - 1]
