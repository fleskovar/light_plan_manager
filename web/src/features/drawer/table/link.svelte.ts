import type { NodePatch } from '$shared';
import { openIssueWindow } from '$lib/app/issue-window.js';
import {
  channelName,
  endpointId,
  isListMessage,
  type CanvasState,
  type ListCommand,
  type ListMessage,
} from '$lib/app/list-window.js';
import { applyChange } from '$lib/board/working.js';
import type { MenuEntry } from '$lib/ui/menu/types.js';
import type { Workspace } from '$lib/workspace/workspace.svelte.js';
import type { CanvasVisibility } from '$features/canvas/visibility.js';
import type { ListHost } from './host.js';

/**
 * The host of the table in the list window. Each request goes to the canvas
 * window over the channel of `list-window.ts`, and the canvas window applies
 * it to its own workspace.
 *
 * The workspace of the list window holds the board for the rows. This class
 * never calls a method of that workspace that writes: no `record`, no
 * `addMembers`, no `scheduleSave`. It changes two things in memory only:
 *
 * - the selection, which follows the selection of the canvas window, and
 * - the fields of a document after an edit, so that the row shows the new
 *   value before the canvas window pushes it. The next read of the board
 *   replaces them.
 */
export class ListLink implements ListHost {
  members = $state.raw<ReadonlySet<string>>(new Set());
  visibility = $state.raw<ReadonlyMap<string, CanvasVisibility>>(new Map());
  /** The id of the canvas window that this list works with, or null when none answered. */
  canvas = $state<string | null>(null);
  readonly popOut = null;

  readonly #id = endpointId();
  readonly #workspace: Workspace;
  readonly #viewId: string;
  readonly #channel: BroadcastChannel | null;

  constructor(workspace: Workspace, viewId: string) {
    this.#workspace = workspace;
    this.#viewId = viewId;
    this.#channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(channelName(viewId));
    this.#channel?.addEventListener('message', this.#onMessage);
    this.#post({ kind: 'hello', from: this.#id });
  }

  get writable(): boolean {
    return this.canvas !== null;
  }

  /** Close the channel. The list window calls it when it closes. */
  dispose(): void {
    this.#channel?.removeEventListener('message', this.#onMessage);
    this.#channel?.close();
  }

  // -- ListHost -------------------------------------------------------------

  addMembers(ids: string[]): void {
    this.#send({ type: 'members', add: ids, remove: [] });
  }

  removeMembers(ids: string[]): void {
    this.#send({ type: 'members', add: [], remove: ids });
  }

  focus(id: string): void {
    this.#workspace.selection.focus(id);
    this.#send({ type: 'focus', id });
  }

  toggle(id: string): void {
    this.#workspace.selection.toggle(id);
    this.#send({ type: 'toggle', id });
  }

  selectOnly(id: string): void {
    this.#workspace.selection.set([id]);
    this.#send({ type: 'selectOnly', id });
  }

  edit(id: string, patch: NodePatch): void {
    if (!this.#send({ type: 'edit', id, patch })) return;
    const node = this.#workspace.node(id);
    if (!node) return;
    applyChange(
      this.#workspace.nodes,
      { kind: 'update', id, nodeKind: node.kind, patch },
      this.#workspace.config,
      this.#workspace.index,
    );
  }

  rowMenu(id: string): MenuEntry[] {
    const node = this.#workspace.node(id);
    if (!node) return [];
    const member = this.members.has(id);
    const offline = !this.writable;
    return [
      { label: 'Select on the canvas', disabled: offline, onSelect: () => this.focus(id) },
      {
        label: 'Show on the canvas',
        hint: member ? undefined : 'Adds to the view',
        disabled: offline,
        onSelect: () => this.#send({ type: 'reveal', id }),
      },
      member
        ? { label: 'Remove from the view', disabled: offline, onSelect: () => this.removeMembers([id]) }
        : { label: 'Add to the view', disabled: offline, onSelect: () => this.addMembers([id]) },
      { separator: true },
      { label: 'Open in its own window', onSelect: () => openIssueWindow(id, this.#viewId) },
    ];
  }

  // -- the channel ------------------------------------------------------------

  #post(message: ListMessage): void {
    this.#channel?.postMessage(message);
  }

  /** Send `command` to the canvas window. Returns false when no canvas window answered. */
  #send(command: ListCommand): boolean {
    const canvas = this.canvas;
    if (canvas === null) return false;
    this.#post({ kind: 'command', from: this.#id, to: canvas, command });
    return true;
  }

  readonly #onMessage = (event: MessageEvent): void => {
    const message = event.data;
    if (!isListMessage(message)) return;
    if (message.kind === 'state') {
      if (this.canvas === null) {
        this.canvas = message.from;
        // A canvas window that opened after this window did not receive the
        // first `hello`, so it does not send its changes yet.
        this.#post({ kind: 'hello', from: this.#id });
      }
      if (message.from === this.canvas) this.#receive(message.state);
      return;
    }
    if (message.from !== this.canvas) return;
    if (message.kind === 'pushed') {
      void this.#workspace.pull(true);
    } else if (message.kind === 'bye') {
      this.canvas = null;
      // Another tab can show the same view. Its canvas answers this `hello`.
      this.#post({ kind: 'hello', from: this.#id });
    }
  };

  #receive(state: CanvasState): void {
    this.members = new Set(state.members);
    this.visibility = new Map(state.visibility);
    const selection = this.#workspace.selection;
    const current = selection.ids;
    if (current.length !== state.selection.length || current.some((id, i) => id !== state.selection[i])) {
      selection.ids = [...state.selection];
    }
  }
}

/**
 * Drop the queue of changes that the view file held when the list window
 * opened, and read the board again.
 *
 * The canvas window owns that queue and pushes it. The list window never
 * pushes, so without this step each read of the board replays the old queue:
 * a pushed new item shows twice, once with its temporary id. The change
 * stays in memory, so the list window still writes nothing.
 */
export async function forgetQueue(workspace: Workspace): Promise<void> {
  if (!workspace.doc.changes.length) return;
  workspace.doc.changes = [];
  await workspace.pull(true);
}
