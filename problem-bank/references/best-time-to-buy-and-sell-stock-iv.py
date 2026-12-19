def maxProfit(k, prices):
    if type(k) is not int or not -(2**31) <= k < 2**31:
        raise ValueError(f"k is not a 32-bit whole number: {k!r}")
    if any(type(x) is not int or not -(2**31) <= x < 2**31 for x in prices):
        raise ValueError(
            f"prices holds a value that is not a 32-bit whole number: {prices}"
        )
    # buy[j] and sell[j]: the best balance after the j-th buy or sell so far.
    buy = [float("-inf")] * (k + 1)
    sell = [0] * (k + 1)
    for price in prices:
        for j in range(1, k + 1):
            buy[j] = max(buy[j], sell[j - 1] - price)
            sell[j] = max(sell[j], buy[j] + price)
    return sell[k]
