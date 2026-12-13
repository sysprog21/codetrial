#include <stdio.h>

/* Runs before main, ahead of every case: no case's output. */
__attribute__((constructor)) static void before_main(void) {
    puts("before main");
}

/* Case i prints a line, prints without a newline, or prints nothing, in
   turn, and returns n so each result names its own case. */
double growthOverPeriods(double x, int n) {
    static int calls = 0;
    switch (calls++ % 3) {
    case 0:
        printf("line %d\n", n);
        break;
    case 1:
        fputs("no newline", stdout);
        break;
    }
    return (double)n;
}
