def merge(intervals):
    if not 1 <= len(intervals) <= 10**4 or any(
        len(pair) != 2
        or not 0 <= pair[0] <= pair[1] <= 10**4
        for pair in intervals
    ):
        raise ValueError(f"outside the stated bounds: {intervals}")
    merged = []
    for start, end in sorted(intervals):
        if not merged or start > merged[-1][1]:
            merged.append([start, end])
        else:
            merged[-1][1] = max(merged[-1][1], end)
    return merged
