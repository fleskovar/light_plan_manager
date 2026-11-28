import type { ConfigDto, TypeDisplay } from '$shared';
import type { WorkingNodes } from '$lib/board/working.js';
import { visibleTree } from './model/visibleTree.js';

/**
 * How the canvas shows each document of the board at this moment.
 *
 * The table, the menus and the canvas read the same answer, because the answer
 * comes from `visibleTree`, the function that decides what the canvas draws.
 *
 * - `drawn`: the canvas draws the document as a node or a frame.
 * - `badge`: the view draws the type of the document as a badge, so the
 *   document is a label on its children.
 * - `folded`: the document is in the view, inside a collapsed node.
 * - `outside`: the document is in the view, but edit mode works inside an
 *   active item that does not hold it. The active item itself is `outside`.
 * - `absent`: the document is not in the view.
 */
export type CanvasVisibility = 'drawn' | 'badge' | 'folded' | 'outside' | 'absent';

/** The sort rank of each state: the states that the canvas shows come first. */
export const VISIBILITY_RANK: Readonly<Record<CanvasVisibility, number>> = {
  drawn: 0,
  badge: 1,
  folded: 2,
  outside: 3,
  absent: 4,
};

/** The text that the table shows for each state, in a tooltip. */
export const VISIBILITY_LABEL: Readonly<Record<CanvasVisibility, string>> = {
  drawn: 'Drawn on the canvas',
  badge: 'Drawn as a badge on its children',
  folded: 'In the view, folded inside a collapsed item',
  outside: 'In the view, outside the item that edit mode works inside',
  absent: 'Not in the view',
};

/** True for the two states in which the canvas shows the document. */
export function isDisplayed(state: CanvasVisibility | undefined): boolean {
  return state === 'drawn' || state === 'badge';
}

/** What `canvasVisibility` reads. The editor's `Workspace` supplies all of it. */
export interface VisibilityInput {
  nodes: WorkingNodes;
  config: ConfigDto;
  members: readonly string[];
  isCollapsed: (id: string) => boolean;
  display: Record<string, TypeDisplay>;
  /** The active item of edit mode, or null when the canvas draws the whole view. */
  scope: string | null;
}

/**
 * The state of each member of the view. A document that the map does not
 * hold is `absent`.
 */
export function canvasVisibility(input: VisibilityInput): Map<string, CanvasVisibility> {
  const tree = visibleTree({
    nodes: input.nodes,
    config: input.config,
    members: [...input.members],
    isCollapsed: input.isCollapsed,
    display: input.display,
    scope: input.scope,
  });

  const states = new Map<string, CanvasVisibility>();
  for (const id of input.members) {
    if (!input.nodes[id]) continue;
    if (tree.visible.has(id)) {
      states.set(id, 'drawn');
      continue;
    }
    // `visibleTree` gives a representative to each member inside the active
    // item. A member without one is outside it, or is a badge with no drawn
    // parent.
    const representative = tree.representative.get(id);
    if (representative === undefined) {
      states.set(id, tree.isBadged(id) && inScope(input, id) ? 'badge' : 'outside');
      continue;
    }
    // A collapsed representative hides the member. Any other representative
    // is the drawn parent that carries the member as a badge.
    states.set(id, input.isCollapsed(representative) ? 'folded' : 'badge');
  }
  return states;
}

/** True when `id` is inside the active item, or when there is no active item. */
function inScope(input: VisibilityInput, id: string): boolean {
  if (input.scope === null) return true;
  const seen = new Set([id]);
  let current = input.nodes[id]?.parentId ?? null;
  while (current && !seen.has(current)) {
    if (current === input.scope) return true;
    seen.add(current);
    current = input.nodes[current]?.parentId ?? null;
  }
  return false;
}

/** The visibility of every member of the workspace's view, as the canvas of the tab draws it. */
export function workspaceVisibility(workspace: {
  nodes: WorkingNodes;
  config: ConfigDto;
  members: string[];
  display: Record<string, TypeDisplay>;
  isCollapsed(id: string): boolean;
  canvasMode: { scope: string | null };
}): Map<string, CanvasVisibility> {
  return canvasVisibility({
    nodes: workspace.nodes,
    config: workspace.config,
    members: workspace.members,
    isCollapsed: (id) => workspace.isCollapsed(id),
    display: workspace.display,
    scope: workspace.canvasMode.scope,
  });
}
