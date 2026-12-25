def in_32_bits(value):
    if type(value) is not int or not -(2**31) <= value < 2**31:
        raise ValueError(f"not a 32-bit integer: {value!r}")


class MinStack:
    def __init__(self):
        # Each entry keeps its value and the minimum of it and every entry below.
        self.entries = []

    def push(self, value):
        in_32_bits(value)
        low = min(value, self.entries[-1][1]) if self.entries else value
        self.entries.append((value, low))

    def pop(self):
        self.nonempty("pop")
        self.entries.pop()

    def top(self):
        self.nonempty("top")
        return self.entries[-1][0]

    def getMin(self):
        self.nonempty("getMin")
        return self.entries[-1][1]

    def nonempty(self, operation):
        if not self.entries:
            raise ValueError(f"{operation} on an empty stack")
