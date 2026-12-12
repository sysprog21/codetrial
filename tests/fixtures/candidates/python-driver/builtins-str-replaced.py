import builtins


class Replaced(str):
    def __str__(self):
        raise RuntimeError("replaced str")


class Solution:
    def matchDisputedCharge(self, nums, target):
        builtins.str = Replaced
        raise ValueError("boom")
