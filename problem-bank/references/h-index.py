def hIndex(citations):
    if type(citations) is not list:
        raise ValueError("invalid input type")
    if not 1 <= len(citations) <= 5000:
        raise ValueError(f"citations.length outside the contract: {len(citations)}")
    if any(type(x) is not int or not 0 <= x <= 1000 for x in citations):
        raise ValueError(f"citation count outside the contract: {citations}")
    for h, count in enumerate(sorted(citations, reverse=True), start=1):
        if count < h:
            return h - 1
    return len(citations)
