import { describe, expect, it } from 'vitest';
import type { MenuEntry, MenuItem } from '$lib/ui/menu/types.js';
import { isHeading, isSeparator } from '$lib/ui/menu/types.js';
import {
  coveringId,
  expansionEntries,
  liveExpansions,
  unfoldFor,
  withExpansion,
} from '$features/drawer/table/expansion.js';
import { buildRows } from '$features/drawer/table/rows.js';
import { sampleBoard } from './fixtures.js';

/**
 * **Expand in table**: the subtree of a row joins the rows that the search
 * and the filters give.
 *
 * The sample board is P > E > F1, F2, with S1 and S2 under F1 and S3 and S4
 * under F2.
 */
const ids = (options: Parameters<typeof buildRows>[1]): string[] =>
  buildRows(sampleBoard(), options).map((row) => row.node.id);

function items(entries: MenuEntry[]): MenuItem[] {
  return entries.filter((entry): entry is MenuItem => !isSeparator(entry) && !isHeading(entry));
}

describe('the rows of an expansion', () => {
  it('lists a search hit with its ancestors only, before an expansion', () => {
    expect(ids({ isExpanded: () => true, search: 'S3' })).toEqual(['P', 'E', 'F2', 'S3']);
  });

  it('adds every child of an expanded parent to the search result', () => {
    const rows = ids({ isExpanded: () => true, search: 'S3', include: new Set(['F2']) });
    expect(rows).toEqual(['P', 'E', 'F2', 'S3', 'S4']);
  });

  it('adds a whole subtree, grandchildren included', () => {
    const rows = ids({ isExpanded: () => true, search: 'S3', include: new Set(['E']) });
    expect(rows).toEqual(['P', 'E', 'F1', 'S1', 'S2', 'F2', 'S3', 'S4']);
  });

  it('lets an expanded subtree pass a filter that rejects it', () => {
    const rows = ids({
      isExpanded: () => true,
      keep: (node) => node.id === 'S1',
      include: new Set(['F2']),
    });
    expect(rows).toEqual(['P', 'E', 'F1', 'S1', 'F2', 'S3', 'S4']);
  });

  it('keeps a folded row folded: the twisty still decides what the walk reaches', () => {
    const rows = ids({
      isExpanded: (id) => id !== 'F2',
      keep: () => false,
      include: new Set(['F2']),
    });
    expect(rows).toEqual(['P', 'E', 'F2']);
  });

  it('applies an expansion above the branch root to the branch', () => {
    const rows = ids({ isExpanded: () => true, keep: () => false, root: 'F1', include: new Set(['E']) });
    expect(rows).toEqual(['F1', 'S1', 'S2']);
  });
});

describe('the menu entry of an expansion', () => {
  const entries = (id: string, included: Set<string>) => {
    const calls: string[] = [];
    const list = items(
      expansionEntries({
        nodes: sampleBoard(),
        id,
        included,
        expand: (target) => calls.push(`expand ${target}`),
        collapse: (target) => calls.push(`collapse ${target}`),
      }),
    );
    return { list, calls };
  };

  it('offers Expand in table on a parent', () => {
    const { list, calls } = entries('F2', new Set());
    expect(list.map((entry) => entry.label)).toEqual(['Expand in table']);
    list[0]!.onSelect?.();
    expect(calls).toEqual(['expand F2']);
  });

  it('disables the entry on a leaf', () => {
    const { list } = entries('S3', new Set());
    expect(list[0]!.disabled).toBe(true);
    expect(list[0]!.hint).toBe('No children');
  });

  it('offers to remove an expansion on the expanded row', () => {
    const { list, calls } = entries('F2', new Set(['F2']));
    expect(list.map((entry) => entry.label)).toEqual(['Remove expansion from table']);
    list[0]!.onSelect?.();
    expect(calls).toEqual(['collapse F2']);
  });

  it('names the expanded ancestor on a row inside an expansion', () => {
    const { list } = entries('F2', new Set(['E']));
    expect(list[0]!.disabled).toBe(true);
    expect(list[0]!.hint).toBe('In E');
  });
});

describe('the set of expansions', () => {
  it('drops an expansion that a new expansion above it covers', () => {
    const next = withExpansion(sampleBoard(), new Set(['F1', 'F2']), 'E');
    expect([...next]).toEqual(['E']);
  });

  it('keeps an expansion in another branch', () => {
    const next = withExpansion(sampleBoard(), new Set(['F1']), 'F2');
    expect([...next].sort()).toEqual(['F1', 'F2']);
  });

  it('finds the expansion that covers a row', () => {
    expect(coveringId(sampleBoard(), new Set(['E']), 'S3')).toBe('E');
    expect(coveringId(sampleBoard(), new Set(['F1']), 'S3')).toBeNull();
  });

  it('opens the folds above, at and under the expanded row, and no others', () => {
    const collapsed = { P: true, F1: true, F2: true, S3: true } as const;
    expect(unfoldFor(sampleBoard(), collapsed, 'F2')).toEqual({ F1: true });
  });

  it('forgets an expansion whose document left the board', () => {
    const nodes = sampleBoard();
    delete nodes['F2'];
    expect([...liveExpansions(nodes, new Set(['F1', 'F2']))]).toEqual(['F1']);
  });
});
