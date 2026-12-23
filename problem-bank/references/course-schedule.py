def canFinish(numCourses, prerequisites):
    # The problem states 1 <= numCourses <= 2000 and course ids from 0 to
    # numCourses - 1; a negative id would quietly index from the end.
    if not 1 <= numCourses <= 2000:
        raise ValueError(f"outside 1 <= numCourses <= 2000: {numCourses!r}")
    if any(not 0 <= c < numCourses for pair in prerequisites for c in pair):
        raise ValueError(f"a course id is outside 0..numCourses - 1: {prerequisites}")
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
