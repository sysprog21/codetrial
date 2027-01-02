def convert(s, numRows):
    # The rows below are allocated up front; the problem states 1..1000.
    if not 1 <= numRows <= 1000:
        raise ValueError(f"outside 1 <= numRows <= 1000: {numRows!r}")
    if not 1 <= len(s) <= 1000:
        raise ValueError(f"outside 1 <= len(s) <= 1000: {len(s)}")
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
