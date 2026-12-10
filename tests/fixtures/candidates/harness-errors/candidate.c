struct ListNode* list(struct ListNode* head, int mode) {
  if (mode == 0) head->next = head;
  return head;
}
struct TreeNode* tree(struct TreeNode* root, int mode) {
  if (mode == 0) root->left = root;
  return root;
}
struct Node* randomAnswer(struct Node* head, int mode) {
  if (mode == 0) return head;
  static struct Node copyNode;
  copyNode = (struct Node){.val = 7};
  struct Node* copy = &copyNode;
  if (mode == 1) copy->next = copy;
  if (mode == 2) copy->random = head;
  return copy;
}
struct Node* graph(struct Node* node, int mode) {
  static struct Node copy = {.val = 1};
  return !node || mode == 0 ? node : &copy;
}
struct Node* next(struct Node* root, int mode) {
  if (root && mode != 0) root->left->next = root->right;
  return root;
}
int prefix(int* values, int size, int mode) {
  return mode == 0 ? -1 : size;
}
