from collections import deque


class RingBuffer:
    def __init__(self, capacity):
        if type(capacity) is not int or not 1 <= capacity <= 10**5:
            raise ValueError(f"capacity out of range: {capacity!r}")
        self.capacity = capacity
        self.values = deque()

    def push(self, value):
        # -1 is what pop and front report for an empty buffer, so it is never
        # a value.
        if type(value) is not int or not -(10**9) <= value <= 10**9 or value == -1:
            raise ValueError(f"value out of range: {value!r}")
        if len(self.values) == self.capacity:
            return False
        self.values.append(value)
        return True

    def pop(self):
        return self.values.popleft() if self.values else -1

    def front(self):
        return self.values[0] if self.values else -1

    def size(self):
        return len(self.values)
