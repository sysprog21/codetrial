import sys
sys.tracebacklimit = 2

def helper(nums):
    raise ValueError("deep")

class Solution:
    def matchDisputedCharge(self, nums, target):
        return [helper(nums)]
