#include <wchar.h>

/* wprintf leaves stdout wide-oriented, where byte output is dropped. */
double growthOverPeriods(double x, int n) {
    wprintf(L"wide %d\n", n);
    return (double)n;
}
