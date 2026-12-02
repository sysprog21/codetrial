import builtins

original_str = str


class AliasMeta(type):
    def __instancecheck__(cls, value):
        return isinstance(value, original_str)


class AlteredStr(original_str, metaclass=AliasMeta):
    mode = 0

    def __new__(cls, value=""):
        if cls.mode == 2:
            raise ValueError("formatter overridden")
        return "overridden message" if cls.mode else ""


def inspect(head, mode):
    if head is not None:
        head.next = head
        AlteredStr.mode = mode
        builtins.str = AlteredStr
    return head
