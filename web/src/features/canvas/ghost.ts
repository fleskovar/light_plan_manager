import { ancestorsOf } from '$lib/board/selectors.js';
import type { WorkingNodes } from '$lib/board/working.js';
import { NODE_HEIGHT, NODE_WIDTH } from './model.js';
import { targetRect, type FlowBox, type Rect } from './search.js';
import type { CanvasVisibility } from './visibility.js';

/**
 * The ghost of a hidden document.
 *
 * A request to focus a document that the canvas does not draw as a node (a
 * click on a row of the table, for example) makes the canvas draw a ghost:
 * a dashed card with the id, the type and the title of the document, beside
 * the drawn node that stands nearest to it. The ghost writes nothing to the
 * view. It disappears when the selection moves to another document, when the
 * selection is cleared, or when the canvas draws the document.
 *
 * A document that the canvas shows as a badge on its children gets no ghost,
 * because the canvas can travel to the nodes that carry the badge.
 */

/** The space between the anchor and the ghost, in canvas units. */
export const GHOST_GAP = 48;

export interface GhostPlacement {
  /** The top-left corner of the ghost, in canvas coordinates. */
  position: { x: number; y: number };
  /**
   * The drawn document beside which the ghost stands: the collapsed node that
   * folds the document, or its nearest drawn ancestor. Null when the canvas
   * draws no ancestor. The ghost then stands at `centre`.
   */
  anchor: string | null;
}

/**
 * Where the ghost of `id` stands. `flow` holds the nodes that the canvas
 * draws. `centre` is the centre of the visible canvas, in canvas
 * coordinates, for a document without a drawn ancestor.
 */
export function ghostPlacement(
  flow: readonly FlowBox[],
  nodes: WorkingNodes,
  id: string,
  centre: { x: number; y: number },
): GhostPlacement {
  for (const ancestor of ancestorsOf(nodes, id)) {
    const rect = targetRect(flow, ancestor.id);
    if (!rect) continue;
    return {
      position: { x: rect.x + rect.width + GHOST_GAP, y: rect.y },
      anchor: ancestor.id,
    };
  }
  return {
    position: { x: centre.x - NODE_WIDTH / 2, y: centre.y - NODE_HEIGHT / 2 },
    anchor: null,
  };
}

/** The rectangle that holds the ghost at `position` and the box of its anchor. */
export function ghostView(position: { x: number; y: number }, anchor: Rect | null): Rect {
  const ghost: Rect = { x: position.x, y: position.y, width: NODE_WIDTH, height: NODE_HEIGHT };
  if (!anchor) return ghost;
  const x = Math.min(ghost.x, anchor.x);
  const y = Math.min(ghost.y, anchor.y);
  return {
    x,
    y,
    width: Math.max(ghost.x + ghost.width, anchor.x + anchor.width) - x,
    height: Math.max(ghost.y + ghost.height, anchor.y + anchor.height) - y,
  };
}

/** The sentence under the title of the ghost: why the canvas does not draw the document. */
export function ghostReason(state: CanvasVisibility, anchor: string | null): string {
  if (state === 'folded') return anchor ? `Folded inside ${anchor}` : 'Folded inside a collapsed item';
  if (state === 'outside') return 'Outside the active item';
  return anchor ? `Not in the view · under ${anchor}` : 'Not in the view';
}

/** True when a focus on a document in `state` draws a ghost. */
export function needsGhost(state: CanvasVisibility | undefined): boolean {
  return state !== 'drawn' && state !== 'badge';
}
