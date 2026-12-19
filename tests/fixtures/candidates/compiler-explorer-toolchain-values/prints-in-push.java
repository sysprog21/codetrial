class BidLedger {
    private final ArrayList<int[]> values = new ArrayList<>();

    public void push(int value) {
        System.out.println("push " + value);
        int least = values.isEmpty() ? value : Math.min(value, values.get(values.size() - 1)[1]);
        values.add(new int[] {value, least});
    }

    public void pop() { values.remove(values.size() - 1); }

    public int top() { return values.get(values.size() - 1)[0]; }

    public int getMin() { return values.get(values.size() - 1)[1]; }
}
