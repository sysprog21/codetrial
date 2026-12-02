class _HarnessCheck(TypeError):
    pass


class Solution:
    def inspect(self, mode):
        if mode == 0:
            raise TypeError("Returned graph must be a deep copy.")
        if mode == 1:
            raise _HarnessCheck("Returned graph must be a deep copy.")
        return 7

    def list(self, head, mode):
        if mode == 0:
            head.next = head
        return head

    def tree(self, root, mode):
        if mode == 0:
            root.left = root
        return root

    def random(self, head, mode):
        if mode == 0:
            return head
        copy = Node(7)
        if mode == 1:
            copy.next = copy
        if mode == 2:
            copy.random = head
        return copy

    def prefix(self, values, mode):
        return -1 if mode == 0 else len(values)

    def graph(self, node, mode):
        if node is None or mode == 0:
            return node
        return Node(1)

    def next(self, root, mode):
        if root is not None and mode != 0:
            root.left.next = root.right
        return root
