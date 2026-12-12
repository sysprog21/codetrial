NOT_FOUND = ValueError("no pair")

def helper(nums):
    raise NOT_FOUND

class Solution:
    def matchDisputedCharge(self, nums, target):
        if len(nums) == 4:
            return helper(nums)
        raise NOT_FOUND
