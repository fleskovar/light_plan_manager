import type { NodePatch } from '$shared';
import type { CanvasVisibility } from '$features/canvas/visibility.js';
import type { MenuEntry } from '$lib/ui/menu/types.js';

/**
 * What the table reads from the canvas, and what it asks the canvas to do.
 *
 * The table shows in two places. In the drawer, the host acts on the
 * workspace of the tab (`drawerHost` in `host.svelte.ts`). In the list
 * window, the host sends each request to the canvas window over a channel
 * (`ListLink` in `link.svelte.ts`). The table reads the board itself, the
 * selection included, from the workspace in its context.
 */
export interface ListHost {
  /** The ids in the view of the canvas. */
  readonly members: ReadonlySet<string>;
  /** How the canvas shows each member. A document that the map does not hold is `absent`. */
  readonly visibility: ReadonlyMap<string, CanvasVisibility>;
  /**
   * False when the table can read the board but cannot change it: a list
   * window that no canvas window answers. The fields and the boxes are then
   * disabled.
   */
  readonly writable: boolean;
  addMembers(ids: string[]): void;
  removeMembers(ids: string[]): void;
  /** Select `id` alone, and move the camera of the canvas to it. */
  focus(id: string): void;
  /** Add `id` to the selection, or remove it. */
  toggle(id: string): void;
  /** Select `id` alone, without a move of the camera. A right-click uses it. */
  selectOnly(id: string): void;
  /** Change the fields of `id`, as `editNode` does. */
  edit(id: string, patch: NodePatch): void;
  /** The entries of the right-click menu of a row, after the entries of the table. */
  rowMenu(id: string): MenuEntry[];
  /** Opens the table in a window of its own. Null hides the pop-out button. */
  popOut: (() => void) | null;
}
