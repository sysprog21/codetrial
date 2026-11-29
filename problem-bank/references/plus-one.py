def plusOne(digits):
    # int() drops leading zeros, which a correct digit-by-digit pass keeps,
    # so a case outside the contract raises instead.
    if any(d not in range(10) for d in digits):
        raise ValueError(f"not a list of decimal digits: {digits}")
    if len(digits) > 1 and digits[0] == 0:
        raise ValueError(f"leading zero: {digits}")
    return [int(d) for d in str(int("".join(map(str, digits))) + 1)]
