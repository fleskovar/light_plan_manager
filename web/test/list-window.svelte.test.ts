import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync } from 'svelte';
import type { BoardSnapshot, IssueDto } from '$shared';
import { emptyView } from '$shared';
import { channelName, isListMessage, type ListMessage } from '$lib/app/list-window.js';
import { listHash, parseRoute } from '$lib/app/router.svelte.js';
import { buildIndex } from '$lib/board/index.js';
import type { WorkingNodes } from '$lib/board/working.js';
import { Workspace } from '$lib/workspace/workspace.svelte.js';
import { connectListWindows } from '$features/drawer/table/bridge.svelte.js';
import { ListLink, forgetQueue } from '$features/drawer/table/link.svelte.js';
import { config, sampleBoard } from './fixtures.js';

/**
 * The list window and the canvas window talk over a `BroadcastChannel`.
 * Each case plays one end with a real `ListLink` or a real bridge, and the
 * other end with a bare channel, so the case can read each message.
 *
 * The sample board is P > E > F1, F2, with S1 and S2 under F1 and S3 and S4
 * under F2.
 */
function makeWorkspace(members: string[], nodes: WorkingNodes = sampleBoard()): Workspace {
  // `autoSave` off: a change of members then starts no timer that writes the view.
  const workspace = new Workspace({ autoSave: () => false });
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

/** Wait until the channel delivered what was posted. Delivery is a task, not a microtask. */
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 20));

/** A bare end of the channel of `viewId` that records each message. */
function peer(viewId: string): { channel: BroadcastChannel; received: ListMessage[] } {
  const channel = new BroadcastChannel(channelName(viewId));
  const received: ListMessage[] = [];
  channel.addEventListener('message', (event) => {
    if (isListMessage(event.data)) received.push(event.data);
  });
  return { channel, received };
}

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

describe('the address of the list window', () => {
  it('reads back the view it names', () => {
    expect(parseRoute(listHash('road map'))).toEqual({ name: 'list', viewId: 'road map' });
  });
});

describe('the list window end', () => {
  it('sends a command only after a canvas answered, and adopts the first canvas', async () => {
    const canvas = peer('v1');
    const workspace = makeWorkspace([]);
    const link = new ListLink(workspace, 'v1');
    cleanups.push(() => link.dispose(), () => canvas.channel.close());
    await settle();
    expect(canvas.received.map((message) => message.kind)).toEqual(['hello']);
    expect(link.writable).toBe(false);

    canvas.channel.postMessage({
      kind: 'state',
      from: 'c1',
      state: { members: ['P', 'E'], visibility: [['P', 'drawn'], ['E', 'folded']], selection: ['S2'] },
    } satisfies ListMessage);
    await settle();

    expect(link.canvas).toBe('c1');
    expect([...link.members]).toEqual(['P', 'E']);
    expect(link.visibility.get('E')).toBe('folded');
    expect(workspace.selection.ids).toEqual(['S2']);

    canvas.channel.postMessage({
      kind: 'state',
      from: 'c2',
      state: { members: ['S4'], visibility: [], selection: [] },
    } satisfies ListMessage);
    await settle();
    expect(link.canvas).toBe('c1');
    expect([...link.members]).toEqual(['P', 'E']);
  });

  it('selects locally and asks the canvas to focus', async () => {
    const canvas = peer('v2');
    const workspace = makeWorkspace([]);
    const link = new ListLink(workspace, 'v2');
    cleanups.push(() => link.dispose(), () => canvas.channel.close());
    canvas.channel.postMessage({
      kind: 'state',
      from: 'c1',
      state: { members: [], visibility: [], selection: [] },
    } satisfies ListMessage);
    await settle();
    canvas.received.length = 0;

    link.focus('S3');
    await settle();
    expect(workspace.selection.primary).toBe('S3');
    expect(canvas.received).toEqual([
      { kind: 'command', from: expect.any(String), to: 'c1', command: { type: 'focus', id: 'S3' } },
    ]);
  });

  it('shows an edit at once, sends it to the canvas, and queues nothing itself', async () => {
    const canvas = peer('v3');
    const workspace = makeWorkspace([]);
    const link = new ListLink(workspace, 'v3');
    cleanups.push(() => link.dispose(), () => canvas.channel.close());
    canvas.channel.postMessage({
      kind: 'state',
      from: 'c1',
      state: { members: [], visibility: [], selection: [] },
    } satisfies ListMessage);
    await settle();
    canvas.received.length = 0;

    link.edit('S3', { title: 'Renamed' });
    await settle();
    expect(workspace.node('S3')?.title).toBe('Renamed');
    expect(workspace.pending).toEqual([]);
    expect(canvas.received[0]).toMatchObject({ kind: 'command', command: { type: 'edit', id: 'S3' } });
  });

  it('turns read-only after the canvas says bye, and reads the board after a push', async () => {
    const canvas = peer('v4');
    const workspace = makeWorkspace([]);
    const pull = vi.spyOn(workspace, 'pull').mockResolvedValue();
    const link = new ListLink(workspace, 'v4');
    cleanups.push(() => link.dispose(), () => canvas.channel.close());
    canvas.channel.postMessage({
      kind: 'state',
      from: 'c1',
      state: { members: [], visibility: [], selection: [] },
    } satisfies ListMessage);
    await settle();

    canvas.channel.postMessage({ kind: 'pushed', from: 'c1' } satisfies ListMessage);
    await settle();
    expect(pull).toHaveBeenCalledWith(true);

    canvas.channel.postMessage({ kind: 'bye', from: 'c1' } satisfies ListMessage);
    await settle();
    expect(link.writable).toBe(false);

    const before = workspace.node('S3')?.title;
    link.edit('S3', { title: 'Lost' });
    expect(workspace.node('S3')?.title).toBe(before);
  });
});

describe('the queue of the list window', () => {
  it('drops the queue that the view file held, and reads the board again', async () => {
    const workspace = makeWorkspace([]);
    workspace.doc.changes = [
      { kind: 'create', id: 'new:1', nodeKind: 'issue', patch: { type: 'user_story', title: 'Draft', parentId: 'F2' } },
    ];
    const pull = vi.spyOn(workspace, 'pull').mockResolvedValue();
    await forgetQueue(workspace);
    expect(workspace.pending).toEqual([]);
    expect(pull).toHaveBeenCalledWith(true);
  });

  it('reads nothing again when the queue is empty', async () => {
    const workspace = makeWorkspace([]);
    const pull = vi.spyOn(workspace, 'pull').mockResolvedValue();
    await forgetQueue(workspace);
    expect(pull).not.toHaveBeenCalled();
  });
});

describe('the canvas window end', () => {
  /** Start the bridge on `workspace`, and return the id it posts as. */
  async function start(workspace: Workspace, viewId: string) {
    const list = peer(viewId);
    const destroy = $effect.root(() => connectListWindows(workspace, viewId));
    flushSync();
    await settle();
    const first = list.received.find((message) => message.kind === 'state');
    if (!first) throw new Error('The bridge posted no state');
    cleanups.push(() => list.channel.close());
    return { list, destroy, id: first.from };
  }

  it('posts its state once the board is open', async () => {
    const workspace = makeWorkspace(['P', 'E']);
    const { list, destroy } = await start(workspace, 'b1');
    cleanups.push(destroy);
    const state = list.received.find((message) => message.kind === 'state');
    expect(state).toMatchObject({ state: { members: ['P', 'E'], selection: [] } });
  });

  it('applies a command addressed to it, and posts the new state to a listener', async () => {
    const workspace = makeWorkspace(['P', 'E']);
    const { list, destroy, id } = await start(workspace, 'b2');
    cleanups.push(destroy);
    list.channel.postMessage({ kind: 'hello', from: 'l1' } satisfies ListMessage);
    await settle();
    list.received.length = 0;

    list.channel.postMessage({
      kind: 'command',
      from: 'l1',
      to: id,
      command: { type: 'members', add: ['S3'], remove: ['E'] },
    } satisfies ListMessage);
    await settle();
    flushSync();
    await settle();

    expect(workspace.members).toEqual(['P', 'S3']);
    const last = list.received.filter((message) => message.kind === 'state').at(-1);
    expect(last).toMatchObject({ state: { members: ['P', 'S3'] } });
  });

  it('ignores a command addressed to another canvas', async () => {
    const workspace = makeWorkspace(['P']);
    const { list, destroy } = await start(workspace, 'b3');
    cleanups.push(destroy);
    list.channel.postMessage({
      kind: 'command',
      from: 'l1',
      to: 'someone-else',
      command: { type: 'focus', id: 'S3' },
    } satisfies ListMessage);
    await settle();
    expect(workspace.selection.primary).toBeNull();
  });

  it('focuses a document on request and says bye when it closes', async () => {
    const workspace = makeWorkspace(['P']);
    const { list, destroy, id } = await start(workspace, 'b4');
    list.channel.postMessage({
      kind: 'command',
      from: 'l1',
      to: id,
      command: { type: 'focus', id: 'S3' },
    } satisfies ListMessage);
    await settle();
    expect(workspace.selection.primary).toBe('S3');

    destroy();
    await settle();
    expect(list.received.at(-1)).toEqual({ kind: 'bye', from: id });
  });
});
