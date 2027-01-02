def findMinArrowShots(points):
    for start, end in points:
        if not start < end:
            raise ValueError(f"not a window with start < end: {[start, end]}")
    arrows = 0
    reach = None
    for start, end in sorted(points, key=lambda p: p[1]):
        if reach is None or start > reach:
            arrows += 1
            reach = end
    return arrows
