def rob(nums):
    if type(nums) is not list:
        raise ValueError("invalid input type")
    if not 1 <= len(nums) <= 100 or not all(
        type(offer) is int and 0 <= offer <= 400 for offer in nums
    ):
        raise ValueError("outside 1 to 100 sites with whole offers from 0 to 400")
    skip, take = 0, 0
    for offer in nums:
        skip, take = take, max(take, skip + offer)
    return take
