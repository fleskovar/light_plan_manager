import type { NodePatch } from '$shared';
import type { CanvasVisibility } from '$features/canvas/visibility.js';
import { listHash, parseRoute } from './router.svelte.js';

/**
 * The list window shows the table of the drawer in a browser window of its
 * own (`ListWindow.svelte`). The pop-out button of the table opens it.
 *
 * Each list window has the name `list-<viewId>`. A second request for the
 * same view finds the window by that name and brings it to the front.
 *
 * The list window reads the board with a workspace of its own, but it never
 * writes the board or the view file. The canvas window holds the view: its
 * members, its layout and the queue of changes. A write from a second
 * workspace sends the view as that workspace loaded it, and the server then
 * stores old members over the members that the canvas saved since. So the
 * list window sends each selection, edit and change of membership to the
 * canvas window, and the canvas window applies it.
 *
 * The two windows talk over a `BroadcastChannel` named by `channelName`:
 *
 * 1. The canvas window posts `state` when its workspace opens, and again
 *    after each change of the members, the canvas visibility or the selection
 *    while a list window listens.
 * 2. A list window posts `hello` when it opens. The first canvas window that
 *    answers with `state` becomes the canvas of the list window.
 * 3. The list window posts `command` messages addressed to that canvas.
 * 4. The canvas window posts `pushed` after a push, and the list window then
 *    reads the board again. It posts `bye` when its screen closes, for
 *    example on a switch to another tab.
 */

/** Wide enough for every column of the table. */
const FEATURES = 'width=1100,height=760,resizable,scrollbars';

export const listWindowName = (viewId: string): string => `list-${viewId}`;

/** The name of the channel between the canvas window and the list windows of `viewId`. */
export const channelName = (viewId: string): string => `lpm-list:${viewId}`;

/** A request from the list window to the canvas window. */
export type ListCommand =
  /** Select `id` alone and move the camera to it. */
  | { type: 'focus'; id: string }
  /** Add `id` to the selection, or remove it. */
  | { type: 'toggle'; id: string }
  /** Select `id` alone, without moving the camera. */
  | { type: 'selectOnly'; id: string }
  /** Add `id` to the view, open each fold above it, and move the camera to it. */
  | { type: 'reveal'; id: string }
  | { type: 'members'; add: string[]; remove: string[] }
  /** Change the fields of `id`, as `editNode` does. */
  | { type: 'edit'; id: string; patch: NodePatch };

/** What the canvas window tells the list windows. */
export interface CanvasState {
  members: string[];
  visibility: [string, CanvasVisibility][];
  selection: string[];
}

export type ListMessage =
  | { kind: 'hello'; from: string }
  | { kind: 'state'; from: string; state: CanvasState }
  | { kind: 'pushed'; from: string }
  | { kind: 'bye'; from: string }
  | { kind: 'command'; from: string; to: string; command: ListCommand };

/** True for a message of this protocol. Each other value is ignored. */
export function isListMessage(value: unknown): value is ListMessage {
  if (!value || typeof value !== 'object') return false;
  const kind = (value as { kind?: unknown }).kind;
  const from = (value as { from?: unknown }).from;
  return (
    typeof from === 'string' &&
    (kind === 'hello' || kind === 'state' || kind === 'pushed' || kind === 'bye' || kind === 'command')
  );
}

/** A random id for one end of the channel. */
export function endpointId(): string {
  return Math.random().toString(36).slice(2, 10);
}

/** True when `target` shows the list of `viewId`. False when the browser does not let this window read it. */
function showsList(target: Window, viewId: string): boolean {
  try {
    const route = parseRoute(target.location.hash);
    return route.name === 'list' && route.viewId === viewId;
  } catch {
    return false;
  }
}

/** Open the list of the view `viewId` in its own window. Returns false when the browser blocked the window. */
export function openListWindow(viewId: string): boolean {
  // An empty address returns the window with this name when one exists, and
  // opens an empty window when none does.
  const target = window.open('', listWindowName(viewId), FEATURES);
  if (!target) return false;
  if (!showsList(target, viewId)) {
    const base = window.location.href.replace(/#.*$/, '');
    target.location.href = `${base}${listHash(viewId)}`;
  }
  target.focus();
  return true;
}
