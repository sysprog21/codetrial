def convert(s, numRows):
    if type(numRows) is not int or not -(2**31) <= numRows < 2**31:
        raise ValueError(f"numRows is not a 32-bit whole number: {numRows!r}")
    if numRows < 1:
        raise ValueError(f"numRows is below 1: {numRows}")
    # A correct candidate counting UTF-16 code units or bytes would place a
    # character outside ASCII differently.
    if not all(ch.isascii() and (ch.isalpha() or ch in ",.") for ch in s):
        raise ValueError(f"not only English letters, ',' and '.': {s!r}")
    if numRows == 1:
        return s
    rows = [""] * numRows
    row, step = 0, 1
    for ch in s:
        rows[row] += ch
        if row in (0, numRows - 1):
            step = 1 if row == 0 else -1
        row += step
    return "".join(rows)
