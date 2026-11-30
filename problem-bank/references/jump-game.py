def canJump(nums):
    if type(nums) is not list:
        raise ValueError("invalid input type")
    if not 1 <= len(nums) <= 10**4 or any(
        type(x) is not int or not 0 <= x <= 10**5 for x in nums
    ):
        raise ValueError(f"outside the stated bounds: {nums}")
    farthest = 0
    for i, steps in enumerate(nums):
        if i > farthest:
            return False
        farthest = max(farthest, i + steps)
    return True
