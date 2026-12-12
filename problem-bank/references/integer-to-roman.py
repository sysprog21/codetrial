def intToRoman(num):
    if type(num) is not int or not 1 <= num <= 3999:
        raise ValueError(f"outside 1..3999: {num}")
    numerals = [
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
    result = ""
    for value, symbol in numerals:
        count, num = divmod(num, value)
        result += symbol * count
    return result
