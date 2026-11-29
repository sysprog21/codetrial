def removeDuplicates(nums):
    if nums != sorted(nums):
        raise ValueError(f"input is not sorted: {nums}")
    kept = sorted(set(nums))
    nums[: len(kept)] = kept
    return len(kept)
