def maxArea(height):
    if any(type(x) is not int or not -(2**31) <= x < 2**31 for x in height):
        raise ValueError(
            f"height holds a value that is not a 32-bit whole number: {height}"
        )
    left, right, best = 0, len(height) - 1, 0
    while left < right:
        best = max(best, (right - left) * min(height[left], height[right]))
        if height[left] < height[right]:
            left += 1
        else:
            right -= 1
    return best
