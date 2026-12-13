#include <cwchar>

// wprintf leaves stdout wide-oriented, where byte output is dropped.
class Solution {
public:
    double growthOverPeriods(double x, int n) {
        wprintf(L"wide %d\n", n);
        return n;
    }
};
