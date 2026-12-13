import codecs
import io
import os
import sys


class Solution:
    def count(self, value):
        if value == 1:
            print("text")
            sys.stdout.buffer.write(b"bytes\n")
        if value == 2:
            print("closed")
            sys.stdout.close()
        if value == 3:
            print("\ud800", end="\r\n")
        if value == 4:
            codecs.getwriter("utf-8")(sys.stdout.detach()).write("detached\n")
        if value == 5:
            os.write(sys.stdout.fileno(), b"")
            print(sys.stdout.name)
        if value == 6:
            # Left in place, and it holds its text until something flushes it.
            sys.stdout = io.TextIOWrapper(sys.stdout.buffer, "utf-8", newline="")
            print("wrapped")
        if value == 7:
            print("last")
        return value
