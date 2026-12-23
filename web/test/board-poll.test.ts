import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BoardSnapshot, IssueDto, ViewDocument } from '$shared';
import { emptyView } from '$shared';
import { editNode } from '$lib/workspace/mutations.js';
import { Workspace } from '$lib/workspace/workspace.svelte.js';
import { config, sampleBoard } from './fixtures.js';

/**
 * The poll of an open window. Many windows share one server, so a window sends
 * one poll at a time and draws nothing again while the board is unchanged.
 */
const INTERVAL = 5000;

const snapshotWith = (title: string): BoardSnapshot => ({
  config,
  issues: Object.values(sampleBoard())
    .filter((node): node is IssueDto => node.kind === 'issue')
    .map((issue) => (issue.id === 'S1' ? { ...issue, title } : issue)),
  periods: [],
  resources: [],
  squads: [],
  templates: [],
  problems: [],
  readAt: '2026-01-01T00:00:00Z',
});

/** The title of S1 on the server. The tag of the board is the title. */
let title: string;
/** The tag of each board request, or null for a request without one. */
let polls: (string | null)[];
/** When set, a board request waits for this promise after the server made its answer. */
let gate: Promise<void> | null;
let workspace: Workspace;

const json = (data: unknown, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(data), { status: 200, headers });

beforeEach(async () => {
  vi.useFakeTimers();
  title = 'one';
  polls = [];
  gate = null;
  const view: ViewDocument = { ...emptyView('roadmap', 'Roadmap'), members: ['S1'] };
  vi.stubGlobal('fetch', async (path: string, init?: RequestInit): Promise<Response> => {
    if (path === '/api/board') {
      const tag = new Headers(init?.headers).get('if-none-match');
      polls.push(tag);
      const etag = `"${title}"`;
      const answer = tag === etag ? new Response(null, { status: 304 }) : json(snapshotWith(title), { etag });
      if (gate) await gate;
      return answer;
    }
    if (path === '/api/me') return json({ id: null });
    if (path.endsWith('/push')) {
      title = 'pushed';
      return json({ idMap: {}, failures: [], board: snapshotWith(title), view: { ...view, changes: [] } });
    }
    if (path.endsWith('/flag')) return json({ id: 'S1', flag: 'blocked', comment: 1 });
    return json(init?.body ? JSON.parse(String(init.body)) : view);
  });
  workspace = new Workspace();
  await workspace.open('roadmap');
});

afterEach(() => {
  workspace.dispose();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const tick = (): Promise<unknown> => vi.advanceTimersByTimeAsync(INTERVAL);

describe('the poll of the board', () => {
  it('sends no second request while the first one waits', async () => {
    let open = (): void => {};
    gate = new Promise((resolve) => (open = resolve));
    for (let i = 0; i < 4; i++) await tick();
    expect(polls).toHaveLength(2); // the load of `open`, and one poll
    open();
    gate = null;
    await tick();
    expect(polls).toHaveLength(3);
  });

  it('keeps every object when the board is unchanged, and still counts the read', async () => {
    const { snapshot, nodes, index, reads } = workspace;
    await tick();
    expect(polls).toEqual([null, '"one"']);
    expect(workspace.snapshot).toBe(snapshot);
    expect(workspace.nodes).toBe(nodes);
    expect(workspace.index).toBe(index);
    expect(workspace.reads).toBe(reads + 1);
  });

  it('shows a change that another process wrote', async () => {
    title = 'two';
    await tick();
    expect(workspace.node('S1')?.title).toBe('two');
    await tick();
    expect(polls.at(-1)).toBe('"two"');
  });

  it('drops an answer that is older than a push', async () => {
    title = 'two'; // so that the late answer holds a snapshot
    let open = (): void => {};
    gate = new Promise((resolve) => (open = resolve));
    await tick();
    editNode(workspace, 'S1', { title: 'pushed' });
    await workspace.push(true);
    open();
    gate = null;
    await vi.advanceTimersByTimeAsync(0);
    expect(workspace.node('S1')?.title).toBe('pushed');
    await tick();
    expect(polls.at(-1)).toBeNull(); // a push gives no tag, so this poll reads the whole board
  });

  it('reads the whole board after a flag, which changes the nodes and not the snapshot', async () => {
    await workspace.setFlag('S1', 'blocked', 'why');
    await tick();
    expect(polls.at(-1)).toBeNull();
  });
});
