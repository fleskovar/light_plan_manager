import { usePreferences } from '$lib/app/preferences.svelte.js';
import { useShell } from '$lib/app/shell.svelte.js';
import { useTabs } from '$lib/app/tabs.svelte.js';
import { usePool } from '$lib/workspace/pool.svelte.js';
import { useWorkspace } from '$lib/workspace/workspace.svelte.js';
import type { MenuBarContext } from './menus.js';

/**
 * The context of the four menus, from the context of the component that calls
 * this function during its initialization. The menu bar and the command bar
 * share it, so both run the same commands on the same view.
 */
export function useMenuBarContext(arrange: () => void): MenuBarContext {
  const pool = usePool();
  return {
    tabs: useTabs(),
    shell: useShell(),
    workspace: useWorkspace(),
    workspaceOf: (id) => pool.get(id),
    preferences: usePreferences(),
    arrange,
  };
}
