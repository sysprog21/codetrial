// Unsynchronized, cout, printf and wcout each buffer apart, so a case's output
// reaches stdout ahead of its marker only if the harness flushes all three.
// The fourth case prints and then throws. A global's constructor prints before
// main, ahead of every case: no case's output.
struct BeforeMain {
    BeforeMain() { cout << "before main" << endl; }
} beforeMain;

class Solution {
public:
    double growthOverPeriods(double x, int n) {
        static int calls = (ios::sync_with_stdio(false), 0);
        switch (calls++ % 4) {
        case 0:
            cout << "cout " << n << "\n";
            break;
        case 1:
            printf("printf %d", n);
            break;
        case 2:
            wcout << L"wcout " << n << L"\n";
            break;
        case 3:
            cout << "throw " << n << "\n";
            throw runtime_error("boom");
        }
        return n;
    }
};
