import io
import sys


class Solution:
    def count(self, value):
        if value == 1:
            print("value =", value)
            # Left replaced: the next case must still get its own output.
            sys.stdout = io.StringIO()
        if value == 2:
            sys.stdout.write("half")
            raise ValueError("two")
        return value
