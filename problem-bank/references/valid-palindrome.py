def isPalindrome(s):
    # A correct candidate may test letters and digits outside ASCII too.
    if not all(" " <= ch <= "~" for ch in s):
        raise ValueError(f"not only printable ASCII: {s!r}")
    kept = [ch.lower() for ch in s if ch.isalnum()]
    return kept == kept[::-1]
