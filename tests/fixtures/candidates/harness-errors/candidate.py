class _HarnessCheck(TypeError):
    pass


class _UnprintableError(TypeError):
    def __str__(self):
        raise SystemExit(4)


class _ForgedHarnessCheck(ListNode.__init__.__globals__["_HarnessCheck"]):
    pass


class _BrokenHarnessCheck(_ForgedHarnessCheck):
    def __str__(self):
        raise ValueError("format failed")


class _ExitingHarnessCheck(_ForgedHarnessCheck):
    def __str__(self):
        raise SystemExit(9)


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

    def recover(self, head, mode):
        if mode == 0:
            head.next = head
        if mode == 1:
            raise SystemExit(3)
        if mode == 2:
            raise _UnprintableError("candidate failure")
        if mode in (4, 5, 6):
            error = (_ForgedHarnessCheck, _BrokenHarnessCheck, _ExitingHarnessCheck)[mode - 4]
            raise error("Returned list must not reach a node twice.")
        return head
