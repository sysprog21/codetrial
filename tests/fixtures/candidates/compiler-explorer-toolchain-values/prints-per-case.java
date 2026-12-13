// Case i prints a line, prints without a newline, or prints and then throws,
// in turn.
class Solution {
    static int calls = 0;

    public double growthOverPeriods(double x, int n) {
        switch (calls++ % 3) {
            case 0:
                System.out.println("line " + n);
                break;
            case 1:
                System.out.print("no newline");
                break;
            default:
                System.out.println("throw " + n);
                throw new IllegalStateException("boom");
        }
        return n;
    }
}
