def maxProfit(prices):
    if any(type(x) is not int or not -(2**31) <= x < 2**31 for x in prices):
        raise ValueError(
            f"prices holds a value that is not a 32-bit whole number: {prices}"
        )
    return sum(max(0, b - a) for a, b in zip(prices, prices[1:]))
