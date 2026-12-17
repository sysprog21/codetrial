def canFinish(numCourses, prerequisites):
    if type(numCourses) is not int or not -(2**31) <= numCourses < 2**31:
        raise ValueError(f"numCourses is not a 32-bit whole number: {numCourses!r}")
    if any(
        type(x) is not int or not -(2**31) <= x < 2**31
        for row in prerequisites
        for x in row
    ):
        raise ValueError(
            f"prerequisites holds a value that is not a 32-bit whole number: {prerequisites}"
        )
    after = [[] for _ in range(numCourses)]
    waiting = [0] * numCourses
    for course, prerequisite in prerequisites:
        after[prerequisite].append(course)
        waiting[course] += 1
    ready = [c for c in range(numCourses) if waiting[c] == 0]
    taken = 0
    while ready:
        course = ready.pop()
        taken += 1
        for nxt in after[course]:
            waiting[nxt] -= 1
            if waiting[nxt] == 0:
                ready.append(nxt)
    return taken == numCourses
