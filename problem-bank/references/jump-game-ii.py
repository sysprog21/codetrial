def jump(nums):
    if type(nums) is not list:
        raise ValueError("invalid input type")
    if not 1 <= len(nums) <= 10**4 or any(
        type(x) is not int or not 0 <= x <= 1000 for x in nums
    ):
        raise ValueError(f"outside the stated bounds: {nums}")
    if len(nums) == 1:
        return 0
    jumps = 0
    end = 0
    farthest = 0
    for i in range(len(nums) - 1):
        farthest = max(farthest, i + nums[i])
        if i == end:
            if farthest == end:
                raise ValueError(f"last index cannot be reached: {nums}")
            jumps += 1
            end = farthest
            if end >= len(nums) - 1:
                return jumps
    return jumps
