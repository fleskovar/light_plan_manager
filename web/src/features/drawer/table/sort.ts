import type { ConfigDto, IssueDto, NodeDto } from '$shared';
import { priorityRank } from '$lib/board/selectors.js';
import {
  VISIBILITY_RANK,
  type CanvasVisibility,
} from '$features/canvas/visibility.js';

/**
 * Which column the rows are sorted by. `canvas` sorts by the visibility on the
 * canvas (`canvasSortKeys`). Any other string names an attribute.
 */
export type SortColumn = 'title' | 'type' | 'status' | 'assignee' | 'period' | 'canvas' | string;

export type SortDir = 'asc' | 'desc';

const byTitle = (a: NodeDto, b: NodeDto): number =>
  a.title.localeCompare(b.title);

const byType = (a: NodeDto, b: NodeDto): number =>
  a.type.localeCompare(b.type);

function issue(a: NodeDto): IssueDto | null {
  return a.kind === 'issue' ? (a as IssueDto) : null;
}

function mkByStatus(config: ConfigDto): (a: NodeDto, b: NodeDto) => number {
  return (a: NodeDto, b: NodeDto): number => {
    const ia = issue(a);
    const ib = issue(b);
    if (!ia && !ib) return 0;
    if (!ia) return -1;
    if (!ib) return 1;
    const st = config.statuses.findIndex((s) => s.id === ia.status);
    const sb = config.statuses.findIndex((s) => s.id === ib.status);
    const ra = st === -1 ? Infinity : st;
    const rb = sb === -1 ? Infinity : sb;
    return ra - rb || ia.title.localeCompare(ib.title);
  };
}

function mkByAssignee(nodes: Record<string, NodeDto>): (a: NodeDto, b: NodeDto) => number {
  return (a: NodeDto, b: NodeDto): number => {
    const ia = issue(a);
    const ib = issue(b);
    const na = ia?.assignee ? nodes[ia.assignee]?.title ?? ia.assignee : '';
    const nb = ib?.assignee ? nodes[ib.assignee]?.title ?? ib.assignee : '';
    if (!na && !nb) return 0;
    if (!na) return 1;
    if (!nb) return -1;
    return na.localeCompare(nb) || ia!.title.localeCompare(ib!.title);
  };
}

function mkByPeriod(nodes: Record<string, NodeDto>): (a: NodeDto, b: NodeDto) => number {
  return (a: NodeDto, b: NodeDto): number => {
    const ia = issue(a);
    const ib = issue(b);
    const na = ia?.period ? nodes[ia.period]?.title ?? ia.period : '';
    const nb = ib?.period ? nodes[ib.period]?.title ?? ib.period : '';
    if (!na && !nb) return 0;
    if (!na) return 1;
    if (!nb) return -1;
    return na.localeCompare(nb) || ia!.title.localeCompare(ib!.title);
  };
}

function mkByAttribute(column: string, config: ConfigDto): (a: NodeDto, b: NodeDto) => number {
  const isPriority = column === config.priorityAttribute;

  return (a: NodeDto, b: NodeDto): number => {
    const ia = issue(a);
    const ib = issue(b);
    if (!ia && !ib) return 0;
    if (!ia) return -1;
    if (!ib) return 1;

    if (isPriority) {
      return priorityRank(config, ia) - priorityRank(config, ib) ||
        ia.title.localeCompare(ib.title);
    }

    const va = ia.attributes[column];
    const vb = ib.attributes[column];

    if (typeof va === 'number' && typeof vb === 'number') {
      return va - vb || ia.title.localeCompare(ib.title);
    }
    if (typeof va === 'string' && typeof vb === 'string') {
      return va.localeCompare(vb) || ia.title.localeCompare(ib.title);
    }
    if (va === undefined || va === null) return 1;
    if (vb === undefined || vb === null) return -1;

    return ia.title.localeCompare(ib.title);
  };
}

/**
 * The sort key of each document for the column `canvas`.
 *
 * - `own` is the rank of the document in `VISIBILITY_RANK`.
 * - `best` is the lowest `own` in the subtree of the document, the document
 *   included.
 *
 * The rows sort by `best` first, so a branch that holds a drawn issue comes
 * before a branch that holds none, even when the parent of the branch is not
 * drawn. A document that `visibility` does not hold is `absent`.
 */
export interface CanvasSortKey {
  own: number;
  best: number;
}

export function canvasSortKeys(
  nodes: Record<string, NodeDto>,
  visibility: ReadonlyMap<string, CanvasVisibility>,
): Map<string, CanvasSortKey> {
  const keys = new Map<string, CanvasSortKey>();
  const all = Object.values(nodes);
  for (const node of all) {
    const own = VISIBILITY_RANK[visibility.get(node.id) ?? 'absent'];
    keys.set(node.id, { own, best: own });
  }
  // Deepest first, so each child gives its best rank to its parent before
  // the parent gives its own best rank to the next level up.
  for (const node of [...all].sort((a, b) => b.depth - a.depth)) {
    if (!node.parentId) continue;
    const parent = keys.get(node.parentId);
    const child = keys.get(node.id)!;
    if (parent && child.best < parent.best) parent.best = child.best;
  }
  return keys;
}

function mkByCanvas(
  keys: ReadonlyMap<string, CanvasSortKey>,
): (a: NodeDto, b: NodeDto) => number {
  const absent = VISIBILITY_RANK.absent;
  return (a: NodeDto, b: NodeDto): number => {
    const ka = keys.get(a.id) ?? { own: absent, best: absent };
    const kb = keys.get(b.id) ?? { own: absent, best: absent };
    return ka.best - kb.best || ka.own - kb.own || a.title.localeCompare(b.title);
  };
}

/** Data that a column needs beyond the config and the nodes. */
export interface SortExtras {
  /** The keys of the column `canvas`. Without them, every row is `absent`. */
  canvas?: ReadonlyMap<string, CanvasSortKey>;
}

function comparatorFor(
  column: SortColumn,
  config: ConfigDto,
  nodes: Record<string, NodeDto>,
  extras: SortExtras,
): (a: NodeDto, b: NodeDto) => number {
  switch (column) {
    case 'canvas':  return mkByCanvas(extras.canvas ?? new Map());
    case 'title':   return byTitle;
    case 'type':    return byType;
    case 'status':  return mkByStatus(config);
    case 'assignee': return mkByAssignee(nodes);
    case 'period':  return mkByPeriod(nodes);
    default:        return mkByAttribute(column, config);
  }
}

/**
 * A sort comparator that preserves hierarchy: it is always applied within each
 * parent's children list, so rows stay grouped under their parent. Callers pass
 * it to `buildRows` the same way `byTitle` was used.
 */
export function columnComparator(
  column: SortColumn,
  dir: SortDir,
  config: ConfigDto,
  nodes: Record<string, NodeDto>,
  extras: SortExtras = {},
): (a: NodeDto, b: NodeDto) => number {
  const cmp = comparatorFor(column, config, nodes, extras);
  if (dir === 'desc') return (a, b) => -cmp(a, b);
  return cmp;
}
