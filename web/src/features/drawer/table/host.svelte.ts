import { openListWindow } from '$lib/app/list-window.js';
import type { Shell } from '$lib/app/shell.svelte.js';
import { editNode } from '$lib/workspace/mutations.js';
import type { Workspace } from '$lib/workspace/workspace.svelte.js';
import { nodeMenu } from '$features/canvas/menus.js';
import { workspaceVisibility, type CanvasVisibility } from '$features/canvas/visibility.js';
import type { RemoteState } from '$features/drawer/remote/remote.svelte.js';
import type { ListHost } from './host.js';

/**
 * The host of the table in the drawer: every request acts on the workspace
 * of the tab. The right-click menu adds the whole node menu of the canvas.
 *
 * Call it while a component initialises, because the members and the
 * visibility are `$derived` values.
 */
export function drawerHost(workspace: Workspace, shell: Shell, remote: RemoteState | undefined): ListHost {
  const members = $derived(new Set(workspace.members));
  const visibility = $derived(
    workspace.ready ? workspaceVisibility(workspace) : new Map<string, CanvasVisibility>(),
  );

  return {
    get members() {
      return members;
    },
    get visibility() {
      return visibility;
    },
    writable: true,
    addMembers: (ids) => workspace.addMembers(ids),
    removeMembers: (ids) => workspace.removeMembers(ids),
    focus: (id) => workspace.selection.focus(id),
    toggle: (id) => workspace.selection.toggle(id),
    selectOnly: (id) => workspace.selection.set([id]),
    edit: (id, patch) => editNode(workspace, id, patch),
    rowMenu: (id) => nodeMenu({ workspace, shell, remote, where: 'list' }, id),
    popOut: () => {
      if (!openListWindow(workspace.doc.id)) {
        workspace.notify('error', 'The browser blocked the list window. Allow popups for this page.');
      }
    },
  };
}
