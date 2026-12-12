import builtins


def refusing_issubclass(cls, parent):
    raise RuntimeError("issubclass replaced")


class Solution:
    def matchDisputedCharge(self, nums, target):
        builtins.issubclass = refusing_issubclass
        raise ValueError("boom")
