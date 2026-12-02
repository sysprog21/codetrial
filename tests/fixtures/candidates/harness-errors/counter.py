class Counter:
    def __init__(self, mode):
        if mode == 0:
            raise TypeError("Returned graph must be a deep copy.")

    def inspect(self, mode):
        if mode == 0:
            raise TypeError("Returned graph must be a deep copy.")
        return 7
