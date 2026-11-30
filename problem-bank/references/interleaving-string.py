def isInterleave(s1, s2, s3):
    if type(s1) is not str or type(s2) is not str or type(s3) is not str:
        raise ValueError("invalid input type")
    if (
        len(s1) > 100
        or len(s2) > 100
        or len(s3) > 200
        or any(not "a" <= char <= "z" for char in s1 + s2 + s3)
    ):
        raise ValueError(
            f"outside the stated string constraints: {s1!r}, {s2!r}, {s3!r}"
        )
    if len(s1) + len(s2) != len(s3):
        return False

    dp = [False] * (len(s2) + 1)
    dp[0] = True

    for i in range(len(s1) + 1):
        for j in range(len(s2) + 1):
            if i == 0 and j == 0:
                continue
            from_s1 = i > 0 and dp[j] and s1[i - 1] == s3[i + j - 1]
            from_s2 = j > 0 and dp[j - 1] and s2[j - 1] == s3[i + j - 1]
            dp[j] = from_s1 or from_s2

    return dp[-1]
