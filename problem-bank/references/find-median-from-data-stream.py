from bisect import insort


class MedianFinder:
    def __init__(self):
        self.values = []

    def addNum(self, num):
        if type(num) is not int or not -(10**5) <= num <= 10**5:
            raise ValueError(f"num out of range: {num!r}")
        insort(self.values, num)

    def findMedian(self):
        n = len(self.values)
        if n == 0:
            raise ValueError("findMedian before any number")
        if n % 2:
            return self.values[n // 2]
        return (self.values[n // 2 - 1] + self.values[n // 2]) / 2
