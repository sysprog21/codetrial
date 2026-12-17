def twoSum(numbers, target):
    if any(type(x) is not int or not -(2**31) <= x < 2**31 for x in numbers):
        raise ValueError(
            f"numbers holds a value that is not a 32-bit whole number: {numbers}"
        )
    if type(target) is not int or not -(2**31) <= target < 2**31:
        raise ValueError(f"target is not a 32-bit whole number: {target!r}")
    # A case outside the contract would fail a correct two-pointer pass.
    if numbers != sorted(numbers):
        raise ValueError(f"numbers is not sorted: {numbers}")
    if any(not -(2**31) <= x < 2**31 for x in [*numbers, target]):
        raise ValueError(f"a value leaves 32 bits: {numbers}, {target}")
    # The problem promises exactly one pair; a case with two fails here.
    where = {}
    pairs = []
    for j, x in enumerate(numbers):
        for i in where.get(target - x, []):
            pairs.append([i + 1, j + 1])
            if len(pairs) > 1:
                raise ValueError(f"more than one right answer: {pairs}")
        where.setdefault(x, []).append(j)
    if not pairs:
        raise ValueError("no right answer")
    return pairs[0]
