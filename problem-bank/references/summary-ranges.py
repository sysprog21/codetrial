def summaryRanges(nums):
    if any(type(x) is not int or not -(2**31) <= x < 2**31 for x in nums):
        raise ValueError(
            f"nums holds a value that is not a 32-bit whole number: {nums}"
        )
    # A correct candidate compares neighbors, which needs strict order, and
    # one in a language with 32-bit int could not hold a wider value.
    if any(a >= b for a, b in zip(nums, nums[1:])):
        raise ValueError(f"nums is not strictly increasing: {nums}")
    if any(not -(2**31) <= x < 2**31 for x in nums):
        raise ValueError(f"a value leaves 32 bits: {nums}")
    ranges = []
    for x in nums:
        if ranges and ranges[-1][1] == x - 1:
            ranges[-1][1] = x
        else:
            ranges.append([x, x])
    return [f"{a}->{b}" if a != b else f"{a}" for a, b in ranges]
