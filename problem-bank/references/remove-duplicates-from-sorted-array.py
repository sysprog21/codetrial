def removeDuplicates(nums):
    if any(type(x) is not int or not -(2**31) <= x < 2**31 for x in nums):
        raise ValueError(
            f"nums holds a value that is not a 32-bit whole number: {nums}"
        )
    if nums != sorted(nums):
        raise ValueError(f"input is not sorted: {nums}")
    kept = sorted(set(nums))
    nums[: len(kept)] = kept
    return len(kept)
