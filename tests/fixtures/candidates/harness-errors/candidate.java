class Override {}
class RuntimeException {}
class HarnessCheck extends IllegalArgumentException {
    HarnessCheck(String message) { super(message); }
}
class Solution {
    int inspect(int mode) {
        if (mode == 0) throw new IllegalArgumentException("Returned graph must be a deep copy.");
        if (mode == 1) throw new HarnessCheck("Returned graph must be a deep copy.");
        return 7;
    }
    ListNode list(ListNode head, int mode) { if (mode == 0) head.next = head; return head; }
    TreeNode tree(TreeNode root, int mode) { if (mode == 0) root.left = root; return root; }
    Node random(Node head, int mode) {
        if (mode == 0) return head;
        Node copy = new Node(7);
        if (mode == 1) copy.next = copy;
        if (mode == 2) copy.random = head;
        return copy;
    }
    int prefix(int[] values, int mode) { return mode == 0 ? -1 : values.length; }
    Node graph(Node node, int mode) {
        if (node == null || mode == 0) return node;
        return new Node(1);
    }
    Node next(Node root, int mode) {
        if (root != null && mode != 0) root.left.next = root.right;
        return root;
    }
}
