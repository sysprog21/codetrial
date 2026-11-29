def isPalindrome(x):
    if not -(2**31) <= x < 2**31:
        raise ValueError(f"not a 32-bit signed value: {x}")
    return str(x) == str(x)[::-1]
