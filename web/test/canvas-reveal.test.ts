import { describe, expect, it } from 'vitest';
import type { BoardSnapshot, IssueDto, NodeDto, TypeDisplay } from '$shared';
import { emptyView } from '$shared';
import { Shell } from '$lib/app/shell.svelte.js';
import { buildIndex } from '$lib/board/index.js';
import type { WorkingNodes } from '$lib/board/working.js';
import type { MenuEntry, MenuItem } from '$lib/ui/menu/types.js';
import { isHeading, isSeparator } from '$lib/ui/menu/types.js';
import { Workspace } from '$lib/workspace/workspace.svelte.js';
import { nodeMenu, revealEntries } from '$features/canvas/menus.js';
import { revealChildren, revealParent } from '$features/canvas/reveal.js';
import {
  canvasVisibility,
  workspaceVisibility,
  type CanvasVisibility,
} from '$features/canvas/visibility.js';
import { branchEntries, parentBranch, type BranchRequest } from '$features/drawer/table/branch.js';
import { filterMatcher } from '$features/drawer/table/filters.js';
import { buildRows } from '$features/drawer/table/rows.js';
import { canvasSortKeys, columnComparator } from '$features/drawer/table/sort.js';
import { config, sampleBoard } from './fixtures.js';

/**
 * Finding a document on the canvas from the list, and the other way round.
 *
 * The sample board is P > E > F1, F2, with S1 and S2 under F1 and S3 and S4
 * under F2. Each case puts some of these documents in the view, then checks
 * what the canvas shows, what a reveal adds, and what the list lists.
 */
function makeWorkspace(members: string[], nodes: WorkingNodes = sampleBoard()): Workspace {
  const workspace = new Workspace();
  workspace.snapshot = {
    config,
    issues: Object.values(nodes).filter((node): node is IssueDto => node.kind === 'issue'),
    periods: [],
    resources: [],
    squads: [],
    templates: [],
    problems: [],
    readAt: new Date().toISOString(),
  } satisfies BoardSnapshot;
  workspace.view = { ...emptyView('test', 'Test'), members };
  workspace.nodes = nodes;
  workspace.index = buildIndex(nodes);
  return workspace;
}

function item(entries: MenuEntry[], label: string): MenuItem {
  const found = entries.find(
    (entry): entry is MenuItem => !isSeparator(entry) && !isHeading(entry) && entry.label === label,
  );
  if (!found) throw new Error(`No menu entry called "${label}"`);
  return found;
}

const ALL = ['P', 'E', 'F1', 'F2', 'S1', 'S2', 'S3', 'S4'];

function states(
  members: string[],
  options: { collapsed?: string[]; display?: Record<string, TypeDisplay>; scope?: string | null } = {},
): Record<string, CanvasVisibility> {
  const collapsed = new Set(options.collapsed ?? []);
  const map = canvasVisibility({
    nodes: sampleBoard(),
    config,
    members,
    isCollapsed: (id) => collapsed.has(id),
    display: options.display ?? {},
    scope: options.scope ?? null,
  });
  return Object.fromEntries(map);
}

describe('canvas visibility', () => {
  it('reports every member as drawn when nothing folds or hides it', () => {
    expect(states(ALL)).toEqual(Object.fromEntries(ALL.map((id) => [id, 'drawn'])));
  });

  it('reports the members inside a collapsed node as folded, and the node as drawn', () => {
    const result = states(ALL, { collapsed: ['F1'] });
    expect(result.F1).toBe('drawn');
    expect(result.S1).toBe('folded');
    expect(result.S2).toBe('folded');
    expect(result.S3).toBe('drawn');
  });

  it('reports a badged level as a badge', () => {
    const result = states(ALL, { display: { feature: 'badge' } });
    expect(result.F1).toBe('badge');
    expect(result.F2).toBe('badge');
    expect(result.S1).toBe('drawn');
  });

  it('reports the members outside the active item of edit mode as outside', () => {
    const result = states(ALL, { scope: 'F1' });
    expect(result.S1).toBe('drawn');
    expect(result.F1).toBe('outside');
    expect(result.S3).toBe('outside');
    expect(result.P).toBe('outside');
  });

  it('holds no state for a document outside the view', () => {
    expect(states(['S1'])).toEqual({ S1: 'drawn' });
  });
});

describe('reveal parent on the canvas', () => {
  it('adds the parent to the view and selects it', () => {
    const workspace = makeWorkspace(['S1']);
    expect(revealParent(workspace, 'S1')).toBe('F1');
    expect(workspace.members).toEqual(['S1', 'F1']);
    expect(workspace.selection.primary).toBe('F1');
  });

  it('opens a collapsed parent, so the child is drawn inside it', () => {
    const workspace = makeWorkspace(['F1', 'S1']);
    workspace.toggleCollapsed('F1');
    expect(workspaceVisibility(workspace).get('S1')).toBe('folded');

    revealParent(workspace, 'S1');
    expect(workspace.isCollapsed('F1')).toBe(false);
    expect(workspaceVisibility(workspace).get('S1')).toBe('drawn');
  });

  it('opens a collapsed member above the parent', () => {
    const workspace = makeWorkspace(['E', 'S1']);
    workspace.toggleCollapsed('E');
    revealParent(workspace, 'S1');
    expect(workspace.isCollapsed('E')).toBe(false);
    expect(workspaceVisibility(workspace).get('F1')).toBe('drawn');
  });

  it('does nothing for a top-level document', () => {
    const workspace = makeWorkspace(['P']);
    expect(revealParent(workspace, 'P')).toBeNull();
    expect(workspace.members).toEqual(['P']);
  });
});

describe('reveal children on the canvas', () => {
  it('adds the document and its direct children to the view, and no grandchild', () => {
    const workspace = makeWorkspace([]);
    expect(revealChildren(workspace, 'E')).toEqual(['F1', 'F2']);
    expect(workspace.members.sort()).toEqual(['E', 'F1', 'F2']);
    expect(workspace.selection.primary).toBe('E');
  });

  it('opens the document when it is collapsed', () => {
    const workspace = makeWorkspace(['F2', 'S3']);
    workspace.toggleCollapsed('F2');
    revealChildren(workspace, 'F2');
    expect(workspace.isCollapsed('F2')).toBe(false);
    expect(workspaceVisibility(workspace).get('S4')).toBe('drawn');
  });

  it('does nothing for a leaf', () => {
    const workspace = makeWorkspace(['S1']);
    expect(revealChildren(workspace, 'S1')).toEqual([]);
    expect(workspace.members).toEqual(['S1']);
  });
});

describe('the reveal entries of a node menu', () => {
  const context = (workspace: Workspace, where?: 'canvas' | 'list') => ({
    workspace,
    shell: new Shell(),
    ...(where ? { where } : {}),
  });

  it('names the parent, and counts the children that the canvas does not show', () => {
    const workspace = makeWorkspace(['F1', 'S1']);
    const entries = revealEntries(context(workspace), workspace.node('F1')!);
    expect(item(entries, 'Reveal parent').hint).toBe('E');
    expect(item(entries, 'Reveal children').hint).toBe('1 hidden');
  });

  it('disables each entry that has nothing to reveal', () => {
    const workspace = makeWorkspace(['P', 'S1']);
    expect(item(revealEntries(context(workspace), workspace.node('P')!), 'Reveal parent').disabled).toBe(true);
    expect(item(revealEntries(context(workspace), workspace.node('S1')!), 'Reveal children').disabled).toBe(true);
  });

  it('says that the entries act on the canvas when the list opens the menu', () => {
    const workspace = makeWorkspace(['S1']);
    const entries = nodeMenu(context(workspace, 'list'), 'S1');
    item(entries, 'Reveal parent on canvas').onSelect?.();
    expect(workspace.members).toContain('F1');
  });
});

describe('the branch of the list', () => {
  const rowIds = (root?: string): string[] =>
    buildRows(sampleBoard(), { isExpanded: () => true, root }).map((row) => row.node.id);

  it('lists the branch root and everything under it, at depth 0', () => {
    expect(rowIds('F2')).toEqual(['F2', 'S3', 'S4']);
    expect(buildRows(sampleBoard(), { isExpanded: () => true, root: 'F2' })[0]!.depth).toBe(0);
  });

  it('lists nothing for a root that the board does not hold', () => {
    expect(rowIds('GONE')).toEqual([]);
  });

  it('asks for the parent branch on Reveal parent, and for the row on Reveal children', () => {
    const requests: BranchRequest[] = [];
    const entries = branchEntries({ nodes: sampleBoard(), id: 'S3', show: (r) => requests.push(r) });
    item(entries, 'Reveal parent').onSelect?.();
    expect(requests).toEqual([{ branch: 'F2', focus: 'S3' }]);
    expect(item(entries, 'Reveal children').disabled).toBe(true);

    const epic = branchEntries({ nodes: sampleBoard(), id: 'E', show: (r) => requests.push(r) });
    item(epic, 'Reveal children').onSelect?.();
    expect(requests.at(-1)).toEqual({ branch: 'E', focus: 'E' });
  });

  it('goes up one level, and to the whole board from the top', () => {
    expect(parentBranch(sampleBoard(), 'F1')).toBe('E');
    expect(parentBranch(sampleBoard(), 'P')).toBeNull();
  });
});

describe('the Displayed filter', () => {
  it('keeps only what the canvas draws, and not what is folded away', () => {
    const nodes = sampleBoard();
    const visibility = canvasVisibility({
      nodes,
      config,
      members: ALL,
      isCollapsed: (id) => id === 'F1',
      display: {},
      scope: null,
    });
    const displayed = new Set([...visibility].filter(([, s]) => s === 'drawn').map(([id]) => id));
    const keep = filterMatcher('drawn', { nodes, config, members: new Set(ALL), displayed })!;
    expect(Object.values(nodes).filter(keep).map((node) => node.id).sort()).toEqual([
      'E', 'F1', 'F2', 'P', 'S3', 'S4',
    ]);
  });
});

describe('sorting by canvas visibility', () => {
  const order = (members: string[], collapsed: string[] = [], dir: 'asc' | 'desc' = 'asc') => {
    const nodes = sampleBoard();
    const visibility = canvasVisibility({
      nodes,
      config,
      members,
      isCollapsed: (id) => collapsed.includes(id),
      display: {},
      scope: null,
    });
    const compare = columnComparator('canvas', dir, config, nodes, {
      canvas: canvasSortKeys(nodes, visibility),
    });
    return buildRows(nodes, { isExpanded: () => true, compare }).map((row) => row.node.id);
  };

  it('puts the drawn children before the hidden ones under each parent', () => {
    // S4 is drawn and S3 is not, so S4 comes first under F2 although S3 sorts first by title.
    expect(order(['F2', 'S4'])).toEqual(['P', 'E', 'F2', 'S4', 'S3', 'F1', 'S1', 'S2']);
  });

  it('puts a branch with a drawn issue first, even when its parent is not drawn', () => {
    // Only S3 is drawn. F2 is not in the view, but it holds S3, so F2 comes before F1.
    expect(order(['S3']).slice(0, 4)).toEqual(['P', 'E', 'F2', 'S3']);
  });

  it('puts a folded issue after a drawn one and before one that is not in the view', () => {
    const nodes: Record<string, NodeDto> = sampleBoard();
    const keys = canvasSortKeys(
      nodes,
      new Map<string, CanvasVisibility>([['S1', 'folded'], ['S2', 'drawn']]),
    );
    expect(keys.get('S2')!.own).toBeLessThan(keys.get('S1')!.own);
    expect(keys.get('S1')!.own).toBeLessThan(keys.get('S3')!.own);
  });

  it('reverses the order when the direction is descending', () => {
    expect(order(['F2', 'S4'], [], 'desc')).toEqual(['P', 'E', 'F1', 'S2', 'S1', 'F2', 'S3', 'S4']);
  });
});
