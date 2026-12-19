def removeDuplicates(nums):
    if any(type(x) is not int or not -(2**31) <= x < 2**31 for x in nums):
        raise ValueError(
            f"nums holds a value that is not a 32-bit whole number: {nums}"
        )
    if nums != sorted(nums):
        raise ValueError(f"input is not sorted: {nums}")
    kept = []
    for x in nums:
        if kept[-2:] != [x, x]:
            kept.append(x)
    nums[: len(kept)] = kept
    return len(kept)
