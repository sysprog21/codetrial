from collections import Counter
from math import gcd


def maxPoints(points):
    if type(points) is not list:
        raise ValueError("invalid input type")
    if not 1 <= len(points) <= 300 or any(
        type(point) is not list or len(point) != 2 for point in points
    ):
        raise ValueError(f"outside 1 to 300 points of [x, y]: {points}")
    if any(
        type(v) is not int or not -(10**4) <= v <= 10**4
        for point in points for v in point
    ):
        raise ValueError(f"invalid coordinate: {points}")
    if len({tuple(point) for point in points}) != len(points):
        raise ValueError(f"duplicate point, outside the stated contract: {points}")
    if len(points) <= 2:
        return len(points)
    best = 1
    for i, (x1, y1) in enumerate(points):
        slopes = Counter()
        for x2, y2 in points[i + 1 :]:
            dx, dy = x2 - x1, y2 - y1
            divisor = gcd(abs(dx), abs(dy))
            dx, dy = dx // divisor, dy // divisor
            if dx < 0 or (dx == 0 and dy < 0):
                dx, dy = -dx, -dy
            slopes[(dx, dy)] += 1
        best = max(best, 1 + max(slopes.values(), default=0))
    return best
