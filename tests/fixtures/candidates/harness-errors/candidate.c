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
  static struct Node high = {.val = 1024};
  static struct Node low = {.val = 0};
  static struct Node wrongStart = {.val = 2};
  static struct Node* neighbors[1];
  static struct Node root = {.val = 1, .numNeighbors = 1, .neighbors = neighbors};
  if (!node || mode == 0) return node;
  switch (mode) {
    case 1: neighbors[0] = node; break;
    case 2: return &high;
    case 3: neighbors[0] = &high; break;
    case 4: neighbors[0] = NULL; break;
    case 5: neighbors[0] = &copy; break;  // Distinct nodes with ID 1.
    case 6: return &wrongStart;
    case 7: return &low;
    case 8: neighbors[0] = &low; break;
    default: return &copy;
  }
  return &root;
}
struct Node* next(struct Node* root, int mode) {
  if (root && mode != 0) root->left->next = root->right;
  return root;
}
int prefix(int* values, int size, int mode) {
  return mode == 0 ? -1 : size;
}
