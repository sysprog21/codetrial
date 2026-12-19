def merge(nums1, m, nums2, n):
    if any(type(x) is not int or not -(2**31) <= x < 2**31 for x in nums1):
        raise ValueError(
            f"nums1 holds a value that is not a 32-bit whole number: {nums1}"
        )
    if type(m) is not int or not -(2**31) <= m < 2**31:
        raise ValueError(f"m is not a 32-bit whole number: {m!r}")
    if any(type(x) is not int or not -(2**31) <= x < 2**31 for x in nums2):
        raise ValueError(
            f"nums2 holds a value that is not a 32-bit whole number: {nums2}"
        )
    if type(n) is not int or not -(2**31) <= n < 2**31:
        raise ValueError(f"n is not a 32-bit whole number: {n!r}")
    # A case outside the contract would fail a correct two-pointer merge,
    # so it raises instead.
    if len(nums1) != m + n or len(nums2) != n:
        raise ValueError(f"lengths do not match m and n: {nums1}, {m}, {nums2}, {n}")
    for part in (nums1[:m], nums2[:n]):
        if part != sorted(part):
            raise ValueError(f"input is not sorted: {part}")
    nums1[:] = sorted(nums1[:m] + nums2[:n])
