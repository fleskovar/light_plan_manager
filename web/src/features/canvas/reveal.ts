import { ancestorsOf, childrenOf } from '$lib/board/selectors.js';
import type { Workspace } from '$lib/workspace/workspace.svelte.js';

/**
 * The actions that put a document and its relatives on the canvas.
 *
 * Each action writes the keys `members` and `layout` of the view file, as the
 * checkboxes of the table and the chevron of a node do. Each action then
 * selects a document with `selection.focus`. The canvas reacts to that call:
 * it moves the camera to the document, and in edit mode it changes the active
 * item when the document is outside it.
 */

/**
 * Open every collapsed member above `id`, so the canvas draws `id`, and
 * select it. The chevron of each node writes the same key `collapsed`.
 */
export function reveal(workspace: Workspace, id: string): void {
  openAncestors(workspace, id);
  workspace.selection.focus(id);
}

/**
 * Open every collapsed member above `id`, without a selection. Returns the ids
 * that it opened. The quick search uses it, because the search moves the
 * camera itself instead of through `selection.focus`.
 */
export function openAncestors(workspace: Workspace, id: string): string[] {
  const members = new Set(workspace.members);
  const opened: string[] = [];
  for (const ancestor of ancestorsOf(workspace.nodes, id)) {
    if (members.has(ancestor.id) && workspace.isCollapsed(ancestor.id)) {
      workspace.toggleCollapsed(ancestor.id);
      opened.push(ancestor.id);
    }
  }
  return opened;
}

/**
 * Put the parent of `id` on the canvas and select the parent. The action adds
 * the parent to the view, opens the parent when it is collapsed, and opens
 * each collapsed member above it. Returns the id of the parent, or null when
 * `id` has no parent on the board.
 */
export function revealParent(workspace: Workspace, id: string): string | null {
  const parentId = workspace.node(id)?.parentId ?? null;
  if (!parentId || !workspace.node(parentId)) return null;
  workspace.addMembers([parentId]);
  if (workspace.isCollapsed(parentId)) workspace.toggleCollapsed(parentId);
  reveal(workspace, parentId);
  return parentId;
}

/**
 * Put `id` and its direct children on the canvas and select `id`. The action
 * adds `id` and each child to the view, opens `id` when it is collapsed, and
 * opens each collapsed member above it. Returns the ids of the children.
 */
export function revealChildren(workspace: Workspace, id: string): string[] {
  const children = childrenOf(workspace.nodes, id, workspace.index).map((child) => child.id);
  if (!children.length) return [];
  workspace.addMembers([id, ...children]);
  if (workspace.isCollapsed(id)) workspace.toggleCollapsed(id);
  reveal(workspace, id);
  return children;
}
