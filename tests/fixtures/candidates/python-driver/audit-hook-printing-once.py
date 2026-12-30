import sys

left = [1]


def refuse(event, args):
    # The next parse of the candidate's code prints, then fails; later ones run.
    if event == "compile" and len(args) > 1 and args[1] == "<candidate>" and left[0]:
        left[0] -= 1
        print("from the hook")
        raise ValueError("refused")


sys.addaudithook(refuse)


def count(value):
    return value
