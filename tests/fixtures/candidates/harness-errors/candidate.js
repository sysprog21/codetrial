function list(head, mode) {
  if (mode === 0) head.next = head;
  return head;
}
function tree(root, mode) {
  if (mode === 0) root.left = root;
  return root;
}
function random(head, mode) {
  if (mode === 0) return head;
  const copy = new globalThis.self.Node(7);
  if (mode === 1) copy.next = copy;
  if (mode === 2) copy.random = head;
  return copy;
}
function graph(node, mode) {
  return !node || mode === 0 ? node : new globalThis.self.Node(1);
}
function next(root, mode) {
  if (root && mode !== 0) root.left.next = root.right;
  return root;
}
function prefix(values, mode) {
  return mode === 0 ? -1 : values.length;
}

globalThis.harnessAnswers = { list, tree, random, graph, next, prefix };
