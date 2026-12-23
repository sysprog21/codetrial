def in_32_bits(value):
    if type(value) is not int or not -(2**31) <= value < 2**31:
        raise ValueError(f"not a 32-bit integer: {value!r}")


class RandomizedSet:
    def __init__(self):
        self.values = set()

    def insert(self, val):
        in_32_bits(val)
        if val in self.values:
            return False
        self.values.add(val)
        return True

    def remove(self, val):
        in_32_bits(val)
        if val not in self.values:
            return False
        self.values.remove(val)
        return True

    def getRandom(self):
        # The judge compares exactly, so a case may call getRandom only while
        # the set holds one value; with two, a correct candidate may return
        # either.
        if len(self.values) != 1:
            raise ValueError(f"getRandom over {len(self.values)} values")
        return next(iter(self.values))
