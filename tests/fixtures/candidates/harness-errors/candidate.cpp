class Solution {
public:
  ListNode* list(ListNode* head, int mode) {
    if (mode == 0) head->next = head;
    return head;
  }
  TreeNode* tree(TreeNode* root, int mode) {
    if (mode == 0) root->left = root;
    return root;
  }
  Node* random(Node* head, int mode) {
    if (mode == 0) return head;
    Node* copy = new Node(7);
    if (mode == 1) copy->next = copy;
    if (mode == 2) copy->random = head;
    return copy;
  }
  Node* graph(Node* node, int mode) {
    return !node || mode == 0 ? node : new Node(1);
  }
  Node* next(Node* root, int mode) {
    if (root && mode != 0) root->left->next = root->right;
    return root;
  }
  int prefix(vector<int>& values, int mode) {
    return mode == 0 ? -1 : (int)values.size();
  }
};
