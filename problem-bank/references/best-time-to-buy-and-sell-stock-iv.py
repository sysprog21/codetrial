def maxProfit(k, prices):
    # The tables below have k + 1 entries; the problem states 0 <= k <= 100.
    if not 0 <= k <= 100:
        raise ValueError(f"outside 0 <= k <= 100: {k!r}")
    if not 1 <= len(prices) <= 1000 or any(not 0 <= p <= 1000 for p in prices):
        raise ValueError(f"outside the stated bounds: {prices}")
    # buy[j] and sell[j]: the best balance after the j-th buy or sell so far.
    buy = [float("-inf")] * (k + 1)
    sell = [0] * (k + 1)
    for price in prices:
        for j in range(1, k + 1):
            buy[j] = max(buy[j], sell[j - 1] - price)
            sell[j] = max(sell[j], buy[j] + price)
    return sell[k]
