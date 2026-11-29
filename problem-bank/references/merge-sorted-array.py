def merge(nums1, m, nums2, n):
    # A case outside the contract would fail a correct two-pointer merge,
    # so it raises instead.
    if len(nums1) != m + n or len(nums2) != n:
        raise ValueError(f"lengths do not match m and n: {nums1}, {m}, {nums2}, {n}")
    for part in (nums1[:m], nums2[:n]):
        if part != sorted(part):
            raise ValueError(f"input is not sorted: {part}")
    nums1[:] = sorted(nums1[:m] + nums2[:n])
