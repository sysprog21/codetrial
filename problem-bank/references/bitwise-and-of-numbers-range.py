def rangeBitwiseAnd(left, right):
    if type(left) is not int or not -(2**31) <= left < 2**31:
        raise ValueError(f"left is not a 32-bit whole number: {left!r}")
    if type(right) is not int or not -(2**31) <= right < 2**31:
        raise ValueError(f"right is not a 32-bit whole number: {right!r}")
    shift = 0
    while left != right:
        left >>= 1
        right >>= 1
        shift += 1
    return left << shift
