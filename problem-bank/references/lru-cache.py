from collections import OrderedDict


class LRUCache:
    def __init__(self, capacity):
        if type(capacity) is not int or not 1 <= capacity <= 3000:
            raise ValueError(f"capacity out of range: {capacity!r}")
        self.capacity = capacity
        # Least recently used first.
        self.values = OrderedDict()

    def get(self, key):
        self.check(key=key)
        if key not in self.values:
            return -1
        self.values.move_to_end(key)
        return self.values[key]

    def put(self, key, value):
        self.check(key=key, value=value)
        self.values[key] = value
        self.values.move_to_end(key)
        if len(self.values) > self.capacity:
            self.values.popitem(last=False)

    @staticmethod
    def check(key, value=0):
        if type(key) is not int or not 0 <= key <= 10**4:
            raise ValueError(f"key out of range: {key!r}")
        if type(value) is not int or not 0 <= value <= 10**5:
            raise ValueError(f"value out of range: {value!r}")
