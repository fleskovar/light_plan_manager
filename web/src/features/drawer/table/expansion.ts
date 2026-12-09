import type { WorkingNodes } from '$lib/board/working.js';
import type { NodeIndex } from '$lib/board/index.js';
import { ancestorsOf, hasChildren, subtreeIds } from '$lib/board/selectors.js';
import type { MenuEntry } from '$lib/ui/menu/types.js';

/**
 * **Expand in table** adds the subtree of one row to the rows of the table.
 *
 * The table holds a set of ids while the tab is open. The view file does not
 * store the set. `buildRows` receives the set in the option `include`, and
 * each document under one of these ids passes the search, the quick filter
 * and the facets. The other rows stay as the search and the filters give
 * them.
 *
 * A typical use: the reader searches for one user story. The table lists the
 * story and its ancestors. A right-click on the feature above the story and
 * **Expand in table** add every child of that feature to the list.
 *
 * **Reveal children** of `branch.ts` differs: it replaces the list with one
 * branch and clears the search and the filters.
 */

/** What `expansionEntries` reads. */
export interface ExpansionInput {
  nodes: WorkingNodes;
  index?: NodeIndex;
  id: string;
  /** The ids that the table expands now. */
  included: ReadonlySet<string>;
  expand: (id: string) => void;
  collapse: (id: string) => void;
}

/** The id in `included` that covers `id`: `id` itself or its nearest ancestor in the set. Null for none. */
export function coveringId(
  nodes: WorkingNodes,
  included: ReadonlySet<string>,
  id: string,
  index?: NodeIndex,
): string | null {
  if (included.has(id)) return id;
  return ancestorsOf(nodes, id, index).find((ancestor) => included.has(ancestor.id))?.id ?? null;
}

/**
 * The menu entry for the row `id`. The entry is **Expand in table** when no
 * id in `included` covers the row, and **Remove from table** for a row that
 * is in `included` itself. A row inside an expanded subtree gets a disabled
 * entry that names the expanded ancestor.
 */
export function expansionEntries(input: ExpansionInput): MenuEntry[] {
  const { nodes, index, id, included, expand, collapse } = input;
  if (included.has(id)) {
    return [{ label: 'Remove expansion from table', onSelect: () => collapse(id) }];
  }
  const cover = coveringId(nodes, included, id, index);
  if (cover) {
    return [{ label: 'Expand in table', hint: `In ${cover}`, disabled: true }];
  }
  const withChildren = hasChildren(nodes, id, index);
  return [
    {
      label: 'Expand in table',
      hint: withChildren ? undefined : 'No children',
      disabled: !withChildren,
      onSelect: () => expand(id),
    },
  ];
}

/**
 * The set after **Expand in table** on `id`. An id in the set that is inside
 * the subtree of `id` leaves the set, because the new id covers it.
 */
export function withExpansion(
  nodes: WorkingNodes,
  included: ReadonlySet<string>,
  id: string,
  index?: NodeIndex,
): Set<string> {
  const inside = new Set(subtreeIds(nodes, id, index));
  const next = new Set([...included].filter((entry) => !inside.has(entry)));
  next.add(id);
  return next;
}

/**
 * The folds of the table after **Expand in table** on `id`: each ancestor
 * of `id`, `id` itself and each document under it are open. Without a
 * search the twisty decides whether the walk reaches a row, so a folded
 * parent would hide the rows that the expansion added.
 */
export function unfoldFor(
  nodes: WorkingNodes,
  collapsed: Readonly<Record<string, true>>,
  id: string,
  index?: NodeIndex,
): Record<string, true> {
  const open = new Set([
    ...subtreeIds(nodes, id, index),
    ...ancestorsOf(nodes, id, index).map((ancestor) => ancestor.id),
  ]);
  return Object.fromEntries(Object.entries(collapsed).filter(([entry]) => !open.has(entry))) as Record<
    string,
    true
  >;
}

/** The ids of `included` that the board still holds. */
export function liveExpansions(nodes: WorkingNodes, included: ReadonlySet<string>): Set<string> {
  return new Set([...included].filter((id) => nodes[id]));
}
