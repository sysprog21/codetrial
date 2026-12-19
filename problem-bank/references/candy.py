def candy(ratings):
    if any(type(x) is not int or not -(2**31) <= x < 2**31 for x in ratings):
        raise ValueError(
            f"ratings holds a value that is not a 32-bit whole number: {ratings}"
        )
    n = len(ratings)
    given = [1] * n
    for i in range(1, n):
        if ratings[i] > ratings[i - 1]:
            given[i] = given[i - 1] + 1
    for i in range(n - 2, -1, -1):
        if ratings[i] > ratings[i + 1]:
            given[i] = max(given[i], given[i + 1] + 1)
    return sum(given)
