import type { ConfigDto, NodeKind } from '$shared';
import { idSerial } from '$lib/board/selectors.js';
import type { WorkingNodes } from '$lib/board/working.js';
import { VISIBILITY_RANK, type CanvasVisibility } from './visibility.js';

/**
 * The quick search of the canvas.
 *
 * The reader types part of an id or a title in the field at the top of the
 * canvas. The field lists the matching documents below it. A pick on one of
 * them selects the document and moves the camera to it (`Canvas.svelte`).
 *
 * The search covers every document of the collection that the view is over,
 * not only the documents that the canvas draws. Each hit carries its canvas
 * state, so the list can say when a pick adds the document to the view or
 * opens a collapsed node.
 */

/** One suggestion of the search field. */
export interface SearchHit {
  id: string;
  title: string;
  typeLabel: string;
  state: CanvasVisibility;
}

export interface SearchInput {
  nodes: WorkingNodes;
  config: ConfigDto;
  /** The collection that the view is over: `issue`, or `template` in a registry view. */
  kind: NodeKind;
  /** The state of each member of the view. A document that it does not hold is `absent`. */
  visibility: ReadonlyMap<string, CanvasVisibility>;
  query: string;
  /** The largest number of hits. The default is `SEARCH_LIMIT`. */
  limit?: number;
}

export const SEARCH_LIMIT = 8;

/**
 * How well a document matches, lowest first. A document matches when every
 * word of the query occurs in its id or in its title. The score then comes
 * from the whole query:
 *
 * | Score | Match |
 * | --- | --- |
 * | 0 | The id equals the query, or the query is the number of the id: `12` for `LP-12`. |
 * | 1 | The id starts with the query. |
 * | 2 | The title starts with the query, or a word of the title does. |
 * | 3 | The id or the title contains the query. |
 * | 4 | Each word occurs, but the whole query does not. |
 *
 * Returns null when the document does not match.
 */
export function matchScore(id: string, title: string, query: string): number | null {
  const needle = query.trim().toLowerCase();
  if (!needle) return null;
  const lowId = id.toLowerCase();
  const lowTitle = title.toLowerCase();
  const words = needle.split(/\s+/);
  if (!words.every((word) => lowId.includes(word) || lowTitle.includes(word))) return null;

  if (lowId === needle) return 0;
  if (/^\d+$/.test(needle) && idSerial(id) === Number(needle)) return 0;
  if (lowId.startsWith(needle)) return 1;
  if (lowTitle.startsWith(needle) || lowTitle.includes(` ${needle}`)) return 2;
  if (lowId.includes(needle) || lowTitle.includes(needle)) return 3;
  return 4;
}

/**
 * The hits for `input.query`, best first. The order is the score of
 * `matchScore`, then the canvas state (drawn first, see `VISIBILITY_RANK`),
 * then the id.
 */
export function searchHits(input: SearchInput): SearchHit[] {
  const limit = input.limit ?? SEARCH_LIMIT;
  const scored: { hit: SearchHit; score: number }[] = [];
  for (const node of Object.values(input.nodes)) {
    if (node.kind !== input.kind) continue;
    const score = matchScore(node.id, node.title, input.query);
    if (score === null) continue;
    scored.push({
      score,
      hit: {
        id: node.id,
        title: node.title,
        typeLabel: input.config.types[node.type]?.label ?? node.type,
        state: input.visibility.get(node.id) ?? 'absent',
      },
    });
  }
  scored.sort(
    (a, b) =>
      a.score - b.score ||
      VISIBILITY_RANK[a.hit.state] - VISIBILITY_RANK[b.hit.state] ||
      a.hit.id.localeCompare(b.hit.id, undefined, { numeric: true }),
  );
  return scored.slice(0, limit).map((entry) => entry.hit);
}

/** What a pick on a hit in each state does, as the list shows it. Null for a drawn hit. */
export const PICK_NOTE: Readonly<Record<CanvasVisibility, string | null>> = {
  drawn: null,
  badge: 'badge',
  folded: 'opens a fold',
  outside: 'leaves the active item',
  absent: 'adds to view',
};

// -- the camera -----------------------------------------------------------

/** A rectangle in canvas coordinates. */
export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The part of a flow node that `targetRect` reads. */
export interface FlowBox {
  id: string;
  parentId?: string;
  position: { x: number; y: number };
  width?: number;
  height?: number;
  data: Record<string, unknown>;
}

/**
 * The rectangle that the camera moves to for `id`: the box of the node, or
 * for a badge the box around each node that carries the badge. Null when the
 * canvas draws neither.
 *
 * Each position goes through the positions of the parents, because a node
 * inside a frame stores a position relative to that frame.
 */
export function targetRect(nodes: readonly FlowBox[], id: string): Rect | null {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const targets = targetNodes(nodes, id);
  if (!targets.length) return null;

  let x1 = Infinity;
  let y1 = Infinity;
  let x2 = -Infinity;
  let y2 = -Infinity;
  for (const node of targets) {
    const origin = absoluteOf(node, byId);
    x1 = Math.min(x1, origin.x);
    y1 = Math.min(y1, origin.y);
    x2 = Math.max(x2, origin.x + (node.width ?? 0));
    y2 = Math.max(y2, origin.y + (node.height ?? 0));
  }
  return { x: x1, y: y1, width: x2 - x1, height: y2 - y1 };
}

/**
 * The drawn nodes that stand for `id`: the node of `id`, or for a badge each
 * node that carries the badge. Empty when the canvas draws neither.
 */
export function targetNodes<T extends FlowBox>(nodes: readonly T[], id: string): T[] {
  const own = nodes.find((node) => node.id === id);
  if (own) return [own];
  return nodes.filter((node) => {
    const lineage = node.data.lineage as { id: string }[] | undefined;
    return lineage?.some((badge) => badge.id === id) ?? false;
  });
}

function absoluteOf(node: FlowBox, byId: ReadonlyMap<string, FlowBox>): { x: number; y: number } {
  let { x, y } = node.position;
  const seen = new Set<string>([node.id]);
  let parent = node.parentId ? byId.get(node.parentId) : undefined;
  while (parent && !seen.has(parent.id)) {
    seen.add(parent.id);
    x += parent.position.x;
    y += parent.position.y;
    parent = parent.parentId ? byId.get(parent.parentId) : undefined;
  }
  return { x, y };
}

/** The zoom limits of a search travel. */
export const TRAVEL_ZOOM = { min: 0.2, max: 1.2 } as const;

/** The share of the canvas that the target takes after the travel, at most. */
const TRAVEL_FILL = 0.6;

/**
 * The zoom that shows `rect` whole on a canvas of `view` pixels. The zoom is
 * at most `TRAVEL_ZOOM.max`, so a single node is not drawn larger than it is
 * read, and at least `TRAVEL_ZOOM.min`.
 */
export function travelZoom(rect: Rect, view: { width: number; height: number }): number {
  const fit = Math.min(
    rect.width > 0 ? (view.width * TRAVEL_FILL) / rect.width : Infinity,
    rect.height > 0 ? (view.height * TRAVEL_FILL) / rect.height : Infinity,
  );
  return Math.max(TRAVEL_ZOOM.min, Math.min(TRAVEL_ZOOM.max, fit));
}

/**
 * The zoom limits of a focus request: a click on a row of the table, a link
 * to an issue, or a reveal action. The flow allows a zoom of 2 at most.
 */
export const FOCUS_ZOOM = { min: 0.2, max: 1.8 } as const;

/** The share of the canvas that the target of a focus request takes, at most. */
export const FOCUS_FILL = 0.8;

/**
 * The zoom that shows `rect` large on a canvas of `view` pixels, for a focus
 * request. The target takes up to `FOCUS_FILL` of the width or the height
 * of the canvas. One node of 264 by 96 units on a canvas of 1000 by 600
 * pixels gets the zoom 1.8, so it is drawn 475 pixels wide.
 */
export function focusZoom(rect: Rect, view: { width: number; height: number }): number {
  const fit = Math.min(
    rect.width > 0 ? (view.width * FOCUS_FILL) / rect.width : Infinity,
    rect.height > 0 ? (view.height * FOCUS_FILL) / rect.height : Infinity,
  );
  return Math.max(FOCUS_ZOOM.min, Math.min(FOCUS_ZOOM.max, fit));
}
