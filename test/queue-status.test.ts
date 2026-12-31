import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { BoardPaths } from '../src/core/index.js';
import {
  blockedTasks,
  createIssue,
  createResource,
  findIssue,
  linkIssue,
  moveNode,
  nextTasks,
} from '../src/core/index.js';
import { createMcpServer } from '../src/mcp/index.js';
import { cleanupBoards, makeBoard, reload } from './helpers.js';

// The status filter of the queue. The numbers in the names are the acceptance
// criteria of part 3 of docs/proposals/agents-in-worktrees.md.
const CLI = fileURLToPath(new URL('../dist/cli/index.js', import.meta.url));

afterAll(cleanupBoards);

/** Epic SH-1 with `ideas` stories in `backlog` (priority high), then one story in `ready` (medium). */
function seed(ideas: number): { paths: BoardPaths; ready: string } {
  const paths = makeBoard('kanban', 'SH', { gates: true, planning: 'queue' });
  createResource(reload(paths), { type: 'person', title: 'Agent' });
  createIssue(reload(paths), { type: 'epic', title: 'Refunds', assignee: 'RS-1' });
  for (let n = 1; n <= ideas; n += 1) story(paths, `Idea ${n}`, 'backlog', 'high');
  return { paths, ready: story(paths, 'Refund an order', 'ready', 'medium') };
}

function story(paths: BoardPaths, title: string, status: string, priority: string): string {
  return createIssue(reload(paths), {
    type: 'story',
    title,
    parentId: 'SH-1',
    assignee: 'RS-1',
    status,
    attributes: { priority },
  }).id;
}

const next = (paths: BoardPaths, options: Parameters<typeof nextTasks>[2] = {}) =>
  nextTasks(reload(paths), 'RS-1', options).map(({ issue, stage }) => `${issue.id} ${stage}`);

describe('next_tasks with a status', () => {
  let paths: BoardPaths;
  let ready: string;
  let client: Client;

  beforeAll(async () => {
    ({ paths, ready } = seed(50));
    client = new Client({ name: 'test', version: '1.0.0' });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await Promise.all([createMcpServer(paths, { user: 'RS-1' }).connect(serverSide), client.connect(clientSide)]);
  });

  async function call(args: Record<string, unknown>): Promise<{ text: string; isError: boolean; ids: string[] }> {
    const result = (await client.callTool({ name: 'next_tasks', arguments: args })) as {
      content: { text: string }[];
      isError?: boolean;
    };
    const text = result.content.map((part) => part.text).join('\n');
    const isError = result.isError === true;
    return { text, isError, ids: isError ? [] : JSON.parse(text).tasks.map((task: { id: string }) => task.id) };
  }

  it('applies the filter before the limit (1)', async () => {
    expect((await call({ limit: 50 })).ids).not.toContain(ready);
    expect((await call({ status: ['ready'], limit: 1 })).ids).toEqual([ready]);
  });

  it('keeps the issues and the order of a call without the filter (2, 3)', async () => {
    const all = (await call({ limit: 50 })).ids;
    expect(all).toEqual(Array.from({ length: 50 }, (_, index) => `SH-${index + 2}`));
    expect((await call({ status: ['backlog', 'ready'], limit: 50 })).ids).toEqual(all);
  });

  it('refuses an unknown status and an empty list (6)', async () => {
    const unknown = await call({ status: ['redy'] });
    expect(unknown.isError).toBe(true);
    expect(unknown.text).toContain('Unknown status "redy"');
    expect(unknown.text).toContain('backlog, ready, in_progress');
    const empty = await call({ status: [] });
    expect(empty.isError).toBe(true);
    expect(empty.text).toContain('backlog, ready, in_progress');
  });

  it('never offers work in an active status', async () => {
    expect((await call({ status: ['in_progress'] })).ids).toEqual([]);
  });
});

describe('the status filter on the queue', () => {
  it('keeps a review (4)', () => {
    const { paths, ready } = seed(0);
    moveNode(reload(paths), findIssue(reload(paths), ready)!, { status: 'done' });
    expect(findIssue(reload(paths), 'SH-1')!.status).toBe('awaiting_review');
    expect(next(paths, { statuses: ['ready'] })).toEqual(['SH-1 review']);
  });

  it('does not offer a blocked story, and filters the blocked list also (5)', () => {
    const { paths, ready } = seed(1);
    linkIssue(reload(paths), findIssue(reload(paths), ready)!, { dependsOn: ['SH-2'] });
    expect(next(paths, { statuses: ['ready'] })).toEqual([]);
    const blocked = (status: string) =>
      blockedTasks(reload(paths), 'RS-1', { statuses: [status] }).map(({ issue }) => issue.id);
    expect(blocked('ready')).toEqual([ready]);
    expect(blocked('backlog')).toEqual([]);
  });
});

describe('lpm task with --status', () => {
  function lpm(paths: BoardPaths, ...args: string[]): { status: number | null; stdout: string; stderr: string } {
    return spawnSync(process.execPath, [CLI, ...args], {
      cwd: paths.root,
      encoding: 'utf8',
      env: { ...process.env, NO_COLOR: '1', LPM_BOARD_PATH: '', LPM_USER: 'RS-1' },
    });
  }

  it('lists only the ready story, and repeats the filter in the command that it suggests (7)', () => {
    const { paths } = seed(2);
    const result = lpm(paths, 'task', 'next', '--status', 'ready');
    expect(result.stdout).toContain('Refund an order');
    expect(result.stdout).not.toContain('Idea');
    expect(result.stdout).toContain('filter --status ready');
    expect(result.stdout).toContain('lpm task start --status ready');
    expect(lpm(paths, 'task', 'next', '--status', 'ready', '--status', 'backlog').stdout).toContain('Idea 1');
  });

  it('claims the ready story, and names the filter when nothing is left (8)', () => {
    const { paths, ready } = seed(2);
    expect(lpm(paths, 'task', 'start', '--status', 'ready').stdout).toContain(`Started ${ready}`);
    expect(findIssue(reload(paths), ready)!.status).toBe('in_progress');

    const empty = lpm(paths, 'task', 'next', '--status', 'ready');
    expect(empty.status).toBe(0);
    expect(empty.stdout).toContain('the filter --status ready removes 2 issue(s) that can start');
    const nothing = lpm(paths, 'task', 'start', '--status', 'ready');
    expect(nothing.status).toBe(1);
    expect(nothing.stderr).toContain('The filter --status ready is active, and it removes 2 issue(s) that can start.');
  });

  it('refuses the filter with an issue id, with another subcommand and with an unknown status (9)', () => {
    const { paths } = seed(1);
    const named = lpm(paths, 'task', 'start', 'SH-2', '--status', 'ready');
    expect(named.status).toBe(1);
    expect(named.stderr).toContain('--status selects from the queue, and you named SH-2');
    expect(findIssue(reload(paths), 'SH-2')!.status).toBe('backlog');

    expect(lpm(paths, 'task', 'done', '--status', 'ready').stderr).toContain('--status applies to "next" and "start" only');
    expect(lpm(paths, 'task', 'next', '--status', 'redy').stderr).toContain('Unknown status "redy"');
  });
});
