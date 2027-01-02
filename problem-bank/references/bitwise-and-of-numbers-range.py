def rangeBitwiseAnd(left, right):
    # A negative left never meets a nonnegative right, since -1 >> 1 stays -1; the
    # problem states 0 <= left <= right.
    if not 0 <= left <= right:
        raise ValueError(f"outside 0 <= left <= right: {left!r}, {right!r}")
    shift = 0
    while left != right:
        left >>= 1
        right >>= 1
        shift += 1
    return left << shift
