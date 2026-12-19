def coinChange(coins, amount):
    if any(type(x) is not int or not -(2**31) <= x < 2**31 for x in coins):
        raise ValueError(
            f"coins holds a value that is not a 32-bit whole number: {coins}"
        )
    if type(amount) is not int or not -(2**31) <= amount < 2**31:
        raise ValueError(f"amount is not a 32-bit whole number: {amount!r}")
    fewest = [0] + [float("inf")] * amount
    for total in range(1, amount + 1):
        for coin in coins:
            if coin <= total:
                fewest[total] = min(fewest[total], fewest[total - coin] + 1)
    return -1 if fewest[amount] == float("inf") else fewest[amount]
