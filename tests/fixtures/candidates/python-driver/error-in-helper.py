def helper(nums, i):
    return nums[i]

class Solution:
    def matchDisputedCharge(self, nums, target):
        a = helper(nums, 0)
        b = helper(nums, 99)
        return [a, b]
