def canCompleteCircuit(gas, cost):
    if any(type(x) is not int or not -(2**31) <= x < 2**31 for x in gas):
        raise ValueError(f"gas holds a value that is not a 32-bit whole number: {gas}")
    if any(type(x) is not int or not -(2**31) <= x < 2**31 for x in cost):
        raise ValueError(
            f"cost holds a value that is not a 32-bit whole number: {cost}"
        )
    # The judge compares exactly, so each case has at most one start; a case
    # with two fails here rather than failing a correct candidate who returns
    # the other one.
    n = len(gas)

    def completes(start):
        tank = 0
        for step in range(n):
            i = (start + step) % n
            tank += gas[i] - cost[i]
            if tank < 0:
                return False
        return True

    starts = [s for s in range(n) if completes(s)]
    if len(starts) > 1:
        raise ValueError(f"{len(starts)} right answers: {starts}")
    return starts[0] if starts else -1
