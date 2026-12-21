/**
 * The dialogs and the menus that are open in this window.
 *
 * Each one registers itself while it is mounted. A shortcut that opens a
 * surface of its own asks `overlayOpen` first, so it does not open over a
 * dialog that waits for an answer.
 */
const open = new Set<symbol>();

/** Register one overlay. Returns the function that removes it, so `onMount(holdOverlay)` works. */
export function holdOverlay(): () => void {
  const self = Symbol('overlay');
  open.add(self);
  return () => {
    open.delete(self);
  };
}

export function overlayOpen(): boolean {
  return open.size > 0;
}
