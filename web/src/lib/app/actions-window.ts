import { actionsHash, parseRoute } from './router.svelte.js';

/**
 * The actions window shows the actions of one issue or template in a browser
 * window of its own (`ActionsWindow.svelte`). The "Actions" button of the
 * issue window opens it.
 *
 * Each actions window has the name `actions-<id>`. A second request for the
 * same issue finds the window by that name and brings it to the front. The
 * window keeps an unsaved form, because it does not load again.
 */

/** Wide enough for the list of actions beside the form. */
const FEATURES = 'width=1100,height=820,resizable,scrollbars';

export const actionsWindowName = (id: string): string => `actions-${id}`;

/** True when `target` shows the actions of `id`. False when the browser does not let this window read it. */
function showsActions(target: Window, id: string): boolean {
  try {
    const route = parseRoute(target.location.hash);
    return route.name === 'actions' && route.nodeId === id;
  } catch {
    return false;
  }
}

/**
 * Open the actions of `id` in their own window, which loads the view
 * `viewId`. Returns false when the browser blocked the window.
 */
export function openActionsWindow(id: string, viewId: string): boolean {
  // An empty address returns the window with this name when one exists, and
  // opens an empty window when none does.
  const target = window.open('', actionsWindowName(id), FEATURES);
  if (!target) return false;
  if (!showsActions(target, id)) {
    const base = window.location.href.replace(/#.*$/, '');
    target.location.href = `${base}${actionsHash(id, viewId)}`;
  }
  target.focus();
  return true;
}
