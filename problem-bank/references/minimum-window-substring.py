from collections import Counter


def minWindow(s, t):
    # The contract promises one shortest window, so a case with two raises.
    need = Counter(t)
    for size in range(len(t), len(s) + 1):
        windows = {
            s[start : start + size]
            for start in range(len(s) - size + 1)
            if not need - Counter(s[start : start + size])
        }
        if len(windows) > 1:
            raise ValueError(f"{len(windows)} right answers: {sorted(windows)}")
        if windows:
            return windows.pop()
    return ""
