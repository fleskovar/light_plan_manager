import type { ConfigDto, QueueScopeLists } from '$shared';
import type { QueueScope } from './queue.js';

/**
 * The rows that the queue editor shows: which branches are open, and what the
 * filter keeps. `queueTree` in `queue.ts` gives the whole tree.
 */
export interface EditorRow extends QueueScope {
  hasChildren: boolean;
  /** Whether the chevron of the row points down. */
  expanded: boolean;
}

export interface EditorOptions {
  config: ConfigDto;
  /** The text of the filter. It matches the title, the id and the type of a row. */
  search?: string;
  /**
   * The rows that the reader opened or folded. An absent id has its default
   * state. The component keeps one record for the filter and one for the list
   * without a filter, so that a fold in one does not change the other.
   */
  toggled?: Readonly<Record<string, boolean>>;
}

/** For each row, the index after the last row inside it. */
function branchEnds(rows: readonly QueueScope[]): number[] {
  const ends = rows.map(() => rows.length);
  const above: number[] = [];
  rows.forEach((row, at) => {
    while (above.length && rows[above[above.length - 1]!]!.level >= row.level) ends[above.pop()!] = at;
    above.push(at);
  });
  return ends;
}

/**
 * The visible rows, in tree order.
 *
 * Without a filter, a row shows when each row above it is open. A row whose
 * children are all work units starts folded, and any other row starts open, so
 * the list starts as the epics and the features.
 *
 * With a filter, a matching row shows with every row above it. Such a branch
 * shows only the rows that match or lead to a match, and its chevron stays
 * folded. The reader opens a row to see everything directly inside it.
 */
export function editorRows(rows: readonly QueueScope[], options: EditorOptions): EditorRow[] {
  const needle = options.search?.trim().toLowerCase() ?? '';
  const ends = branchEnds(rows);
  const matches = rows.map(({ issue }) => {
    const label = options.config.types[issue.type]?.label ?? '';
    return [issue.title, issue.id, issue.type, label].some((text) => text.toLowerCase().includes(needle));
  });

  const shown: EditorRow[] = [];
  /** Show the rows from `from` to `to`. With `all`, a row shows although it does not match the filter. */
  const walk = (from: number, to: number, all: boolean): void => {
    for (let at = from; at < to; at = ends[at]!) {
      const row = rows[at]!;
      const end = ends[at]!;
      const hasChildren = end > at + 1;
      const leads = needle !== '' && matches.slice(at + 1, end).some(Boolean);
      if (needle && !matches[at] && !leads && !all) continue;

      const groups = rows.slice(at + 1, end).some((inner) => inner.level === row.level + 1 && !inner.unit);
      const chosen = options.toggled?.[row.issue.id] ?? (needle === '' && groups);
      const expanded = hasChildren && chosen;
      shown.push({ ...row, hasChildren, expanded });
      if (expanded || leads) walk(at + 1, end, expanded);
    }
  };
  walk(0, rows.length, false);
  return shown;
}

/** The state that **Expand all** and **Collapse all** give to every row that holds others. */
export function toggleAll(rows: readonly QueueScope[], open: boolean): Record<string, boolean> {
  return Object.fromEntries(rows.filter((row) => !row.unit).map((row) => [row.issue.id, open]));
}

/** The count beside a row whose content is switched the other way, or null. */
export function differsLabel(row: QueueScope): string | null {
  if (!row.differs) return null;
  return row.excludedBy === null ? `${row.differs} off inside` : `${row.differs} on inside`;
}

/** The tooltip of the box of a row. */
export function stateTitle(row: QueueScope): string {
  if (row.excludedBy === null) return 'In the queue';
  return row.excludedBy === row.issue.id ? 'Not in the queue' : `Not in the queue, because of ${row.excludedBy}`;
}

export function sameLists(a: QueueScopeLists, b: QueueScopeLists): boolean {
  const same = (x: readonly string[], y: readonly string[]): boolean =>
    x.length === y.length && x.every((id, at) => id === y[at]);
  return same(a.excluded, b.excluded) && same(a.included, b.included);
}

/** `3 parts of the plan excluded, 1 offered inside them`, for the heading of the panel. */
export function scopeSummary(lists: QueueScopeLists): string {
  const count = lists.excluded.length;
  const parts = `${count} ${count === 1 ? 'part' : 'parts'} of the plan excluded`;
  return lists.included.length ? `${parts}, ${lists.included.length} offered inside` : parts;
}
