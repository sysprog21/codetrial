def removeDuplicates(nums):
    if nums != sorted(nums):
        raise ValueError(f"input is not sorted: {nums}")
    kept = []
    for x in nums:
        if kept[-2:] != [x, x]:
            kept.append(x)
    nums[: len(kept)] = kept
    return len(kept)
