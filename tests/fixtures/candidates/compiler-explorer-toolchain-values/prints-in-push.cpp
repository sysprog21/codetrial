// A global's constructor prints before main, ahead of every case.
struct BeforeMain {
    BeforeMain() { printf("before main\n"); }
} beforeMain;

class BidLedger {
    vector<pair<int, int>> values;

public:
    void push(int value) {
        cout << "push " << value << "\n";
        values.push_back({value, values.empty() ? value : min(value, values.back().second)});
    }
    void pop() { values.pop_back(); }
    int top() { return values.back().first; }
    int getMin() { return values.back().second; }
};
