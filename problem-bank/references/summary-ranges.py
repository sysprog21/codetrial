def summaryRanges(nums):
    # A correct candidate compares neighbors, which needs strict order.
    if any(a >= b for a, b in zip(nums, nums[1:])):
        raise ValueError(f"nums is not strictly increasing: {nums}")
    ranges = []
    for x in nums:
        if ranges and ranges[-1][1] == x - 1:
            ranges[-1][1] = x
        else:
            ranges.append([x, x])
    return [f"{a}->{b}" if a != b else f"{a}" for a, b in ranges]
