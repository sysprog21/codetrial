VALUES = {"I": 1, "V": 5, "X": 10, "L": 50, "C": 100, "D": 500, "M": 1000}
NUMERALS = [
    (1000, "M"),
    (900, "CM"),
    (500, "D"),
    (400, "CD"),
    (100, "C"),
    (90, "XC"),
    (50, "L"),
    (40, "XL"),
    (10, "X"),
    (9, "IX"),
    (5, "V"),
    (4, "IV"),
    (1, "I"),
]


def encode(value):
    out = ""
    for amount, numeral in NUMERALS:
        count, value = divmod(value, amount)
        out += numeral * count
    return out


def romanToInt(s):
    if any(letter not in VALUES for letter in s):
        raise ValueError(f"not an uppercase Roman numeral: {s!r}")
    total = 0
    for i, letter in enumerate(s):
        value = VALUES[letter]
        if i + 1 < len(s) and value < VALUES[s[i + 1]]:
            total -= value
        else:
            total += value
    # A malformed numeral such as IIII or IC may decode differently from
    # one correct candidate to the next, so it raises instead.
    if not 1 <= total <= 3999 or encode(total) != s:
        raise ValueError(f"not a valid Roman numeral: {s!r}")
    return total
