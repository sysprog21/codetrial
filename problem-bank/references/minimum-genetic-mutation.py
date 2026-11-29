from collections import deque


def minMutation(startGene, endGene, bank):
    allowed = set(bank)
    seen = {startGene}
    queue = deque([(startGene, 0)])
    while queue:
        gene, steps = queue.popleft()
        if gene == endGene:
            return steps
        for i in range(len(gene)):
            for letter in "ACGT":
                nxt = gene[:i] + letter + gene[i + 1 :]
                if nxt in allowed and nxt not in seen:
                    seen.add(nxt)
                    queue.append((nxt, steps + 1))
    return -1
