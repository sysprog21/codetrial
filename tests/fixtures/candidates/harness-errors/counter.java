class Counter {
    Counter(int mode) { if (mode == 0) throw new IllegalArgumentException("Returned graph must be a deep copy."); }
    int inspect(int mode) {
        if (mode == 0) throw new IllegalArgumentException("Returned graph must be a deep copy.");
        return 7;
    }
}
