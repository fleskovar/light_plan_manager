import { untrack } from 'svelte';
import {
  channelName,
  endpointId,
  isListMessage,
  type CanvasState,
  type ListCommand,
  type ListMessage,
} from '$lib/app/list-window.js';
import { editNode } from '$lib/workspace/mutations.js';
import type { Workspace } from '$lib/workspace/workspace.svelte.js';
import { reveal } from '$features/canvas/reveal.js';
import { workspaceVisibility } from '$features/canvas/visibility.js';

/**
 * The canvas end of the channel to the list windows of one view.
 *
 * `Workspace.svelte` calls this function while it initialises. The function
 * then does four things until the component is destroyed:
 *
 * - It posts the state of the canvas once the workspace is ready, so that a
 *   list window that waits finds this canvas.
 * - After a list window posts `hello`, it posts the state again after each
 *   change of the members, the canvas visibility or the selection.
 * - It applies each command addressed to it to the workspace of the tab.
 * - It posts `pushed` after each push of the workspace, and `bye` when the
 *   component is destroyed or the page closes.
 *
 * @see $lib/app/list-window.ts for the protocol.
 */
export function connectListWindows(workspace: Workspace, viewId: string): void {
  if (typeof BroadcastChannel === 'undefined') return;
  const id = endpointId();
  const channel = new BroadcastChannel(channelName(viewId));
  /** True after a list window posted `hello`. Before that, nobody reads the state. */
  let listening = $state(false);
  let announced = false;

  const post = (message: ListMessage): void => channel.postMessage(message);

  const current = (): CanvasState => ({
    members: [...workspace.members],
    visibility: [...workspaceVisibility(workspace)],
    selection: [...workspace.selection.ids],
  });

  function apply(command: ListCommand): void {
    if (!workspace.ready) return;
    switch (command.type) {
      case 'focus':
        if (workspace.node(command.id)) workspace.selection.focus(command.id);
        return;
      case 'toggle':
        workspace.selection.toggle(command.id);
        return;
      case 'selectOnly':
        workspace.selection.set([command.id]);
        return;
      case 'reveal':
        if (!workspace.node(command.id)) return;
        workspace.addMembers([command.id]);
        reveal(workspace, command.id);
        return;
      case 'members':
        if (command.add.length) workspace.addMembers(command.add);
        if (command.remove.length) workspace.removeMembers(command.remove);
        return;
      case 'edit':
        editNode(workspace, command.id, command.patch);
        return;
    }
  }

  function onMessage(event: MessageEvent): void {
    const message = event.data;
    if (!isListMessage(message)) return;
    if (message.kind === 'hello') {
      listening = true;
      if (workspace.ready) post({ kind: 'state', from: id, state: current() });
    } else if (message.kind === 'command' && message.to === id) {
      apply(message.command);
    }
  }

  const goodbye = (): void => post({ kind: 'bye', from: id });
  const pushed = (): void => post({ kind: 'pushed', from: id });

  channel.addEventListener('message', onMessage);
  if (typeof window !== 'undefined') window.addEventListener('pagehide', goodbye);
  workspace.onPushed = pushed;

  // The first state, once the board is open.
  $effect(() => {
    if (!workspace.ready || announced) return;
    announced = true;
    untrack(() => post({ kind: 'state', from: id, state: current() }));
  });

  // Each later state, while a list window listens.
  $effect(() => {
    if (!listening || !workspace.ready) return;
    const state = current();
    untrack(() => post({ kind: 'state', from: id, state }));
  });

  $effect(() => () => {
    goodbye();
    if (workspace.onPushed === pushed) workspace.onPushed = null;
    if (typeof window !== 'undefined') window.removeEventListener('pagehide', goodbye);
    channel.removeEventListener('message', onMessage);
    channel.close();
  });
}
