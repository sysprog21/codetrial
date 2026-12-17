def containsNearbyDuplicate(nums, k):
    if any(type(x) is not int or not -(2**31) <= x < 2**31 for x in nums):
        raise ValueError(
            f"nums holds a value that is not a 32-bit whole number: {nums}"
        )
    if type(k) is not int or not -(2**31) <= k < 2**31:
        raise ValueError(f"k is not a 32-bit whole number: {k!r}")
    last = {}
    for i, value in enumerate(nums):
        if value in last and i - last[value] <= k:
            return True
        last[value] = i
    return False
