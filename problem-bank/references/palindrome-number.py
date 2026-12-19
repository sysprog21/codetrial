def isPalindrome(x):
    if type(x) is not int or not -(2**31) <= x < 2**31:
        raise ValueError(f"x is not a 32-bit whole number: {x!r}")
    if not -(2**31) <= x < 2**31:
        raise ValueError(f"not a 32-bit signed value: {x}")
    return str(x) == str(x)[::-1]
