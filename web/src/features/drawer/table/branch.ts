import type { WorkingNodes } from '$lib/board/working.js';
import type { NodeIndex } from '$lib/board/index.js';
import { hasChildren } from '$lib/board/selectors.js';
import type { MenuEntry } from '$lib/ui/menu/types.js';

/**
 * The branch of the table: one document whose subtree the table shows.
 *
 * The table holds the id of that document while the tab is open. The view file
 * does not store it. The rows start at the document (`buildRows` with the
 * option `root`), and the toolbar names the document, with a button to go up
 * one level and a button to show the whole board again.
 *
 * A right-click on a row offers two ways to set the branch:
 *
 * - **Reveal parent** shows the parent of the row with all of its children,
 *   so the row and its siblings are listed together.
 * - **Reveal children** shows the row with all of its children.
 */

/** The ids that `branchEntries` passes to its callback. */
export interface BranchRequest {
  /** The document whose branch the table shows. */
  branch: string;
  /** The row that the table scrolls to after the change. */
  focus: string;
}

/**
 * The entries **Reveal parent** and **Reveal children** for the row `id`,
 * followed by a separator. `show` receives the branch to show.
 */
export function branchEntries(input: {
  nodes: WorkingNodes;
  index?: NodeIndex;
  id: string;
  show: (request: BranchRequest) => void;
}): MenuEntry[] {
  const { nodes, index, id, show } = input;
  const parentId = nodes[id]?.parentId ?? null;
  const parent = parentId ? nodes[parentId] : undefined;
  const withChildren = hasChildren(nodes, id, index);

  return [
    {
      label: 'Reveal parent',
      hint: parent ? parent.id : 'No parent',
      disabled: !parent,
      onSelect: () => {
        if (parent) show({ branch: parent.id, focus: id });
      },
    },
    {
      label: 'Reveal children',
      hint: withChildren ? undefined : 'No children',
      disabled: !withChildren,
      onSelect: () => show({ branch: id, focus: id }),
    },
    { separator: true },
  ];
}

/** The branch one level up from `branch`: its parent, or null for the whole board. */
export function parentBranch(nodes: WorkingNodes, branch: string): string | null {
  const parentId = nodes[branch]?.parentId ?? null;
  return parentId && nodes[parentId] ? parentId : null;
}
