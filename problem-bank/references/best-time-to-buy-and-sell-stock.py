def maxProfit(prices):
    if any(type(x) is not int or not -(2**31) <= x < 2**31 for x in prices):
        raise ValueError(
            f"prices holds a value that is not a 32-bit whole number: {prices}"
        )
    best, low = 0, float("inf")
    for price in prices:
        low = min(low, price)
        best = max(best, price - low)
    return best
