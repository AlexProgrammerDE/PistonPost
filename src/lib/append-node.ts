// Workers add HTMLRewriter's string-only append method to the DOM Element type.
function isParentNode(node: Node): node is ParentNode {
  return "append" in node
}

export function appendNode(parent: Node, child: Node) {
  if (isParentNode(parent)) parent.append(child)
}
