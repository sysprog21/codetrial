def coinChange(coins, amount):
    # The table below has amount + 1 entries; the problem states 0..10^4.
    if not 0 <= amount <= 10**4:
        raise ValueError(f"outside 0 <= amount <= 10^4: {amount!r}")
    if not 1 <= len(coins) <= 12 or any(coin < 1 for coin in coins):
        raise ValueError(f"outside 1 to 12 positive coins: {coins}")
    fewest = [0] + [float("inf")] * amount
    for total in range(1, amount + 1):
        for coin in coins:
            if coin <= total:
                fewest[total] = min(fewest[total], fewest[total - coin] + 1)
    return -1 if fewest[amount] == float("inf") else fewest[amount]
