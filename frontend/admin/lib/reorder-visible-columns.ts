/** Reorder the visible slots only. Hidden/filtered columns retain their
 * slots in the complete user order, including IDs absent from dictionaries. */
export function reorderVisibleColumns(
  fullOrder: string[], visibleOrder: string[], draggedId: string, targetId: string,
): string[] {
  const from = visibleOrder.indexOf(draggedId);
  const to = visibleOrder.indexOf(targetId);
  if (from < 0 || to < 0 || from === to) return fullOrder;
  const reordered = [...visibleOrder];
  reordered.splice(from, 1);
  reordered.splice(to, 0, draggedId);
  const visible = new Set(visibleOrder);
  let index = 0;
  return fullOrder.map((id) => visible.has(id) ? reordered[index++] : id);
}
