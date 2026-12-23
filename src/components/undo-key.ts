/** ⌘Z or Ctrl+Z, unless it belongs to the text being typed. */
export function isUndoKey(e: KeyboardEvent) {
  const typing = e.target instanceof HTMLElement && e.target.matches("input:not([type=checkbox], [type=radio]), textarea, [contenteditable]");
  return (e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "z" && !typing;
}
