import heapq


def findMaximizedCapital(k, w, profits, capital):
    if type(profits) is not list or type(capital) is not list:
        raise ValueError("invalid input type")
    if (
        type(k) is not int or not 1 <= k <= 10**5
        or type(w) is not int or not 0 <= w <= 10**9
        or not 1 <= len(profits) == len(capital) <= 10**5
        or any(type(p) is not int or not 0 <= p <= 10**4 for p in profits)
        or any(type(c) is not int or not 0 <= c <= 10**9 for c in capital)
    ):
        raise ValueError(f"outside the stated bounds: {k}, {w}, {profits}, {capital}")
    projects = sorted(zip(capital, profits))
    available = []
    index = 0

    for _ in range(k):
        while index < len(projects) and projects[index][0] <= w:
            heapq.heappush(available, -projects[index][1])
            index += 1

        if not available:
            break

        w -= heapq.heappop(available)

    return w
