def fullJustify(words, maxWidth):
    if type(maxWidth) is not int or not -(2**31) <= maxWidth < 2**31:
        raise ValueError(f"maxWidth is not a 32-bit whole number: {maxWidth!r}")
    if not 1 <= maxWidth <= 100:
        raise ValueError(f"maxWidth outside 1 to 100: {maxWidth}")
    # A word with a space, past the width or outside ASCII would be laid out
    # differently by a correct candidate counting UTF-16 code units or bytes.
    if not words or any(
        not 1 <= len(w) <= maxWidth or not all("!" <= ch <= "~" for ch in w)
        for w in words
    ):
        raise ValueError(
            f"not 1 to {maxWidth} ASCII characters without a space: {words}"
        )
    lines = [[]]
    for word in words:
        line = lines[-1]
        if line and len(" ".join(line + [word])) > maxWidth:
            lines.append([word])
        else:
            line.append(word)
    out = []
    for line in lines[:-1]:
        gaps = len(line) - 1
        if not gaps:
            out.append(line[0].ljust(maxWidth))
            continue
        spaces = maxWidth - sum(map(len, line))
        text = ""
        for i, word in enumerate(line[:-1]):
            # The leftmost gaps take the extra spaces.
            text += word + " " * (spaces // gaps + (i < spaces % gaps))
        out.append(text + line[-1])
    out.append(" ".join(lines[-1]).ljust(maxWidth))
    return out
