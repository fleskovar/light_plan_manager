import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { BoardPaths } from '../src/core/index.js';
import {
  approveConditions,
  findIssue,
  linkIssue,
  listComments,
  moveNode,
  readIssueConditions,
  setCurrentUser,
} from '../src/core/index.js';
import { createMcpServer } from '../src/mcp/index.js';
import { runAgentQueue } from '../src/runner/index.js';
import type { GitDriver, LoopOptions, PiRunner } from '../src/runner/index.js';
import { settleVerification } from '../src/server/conditions.js';
import { startBoardServer } from '../src/server/index.js';
import { cleanupBoards, reload } from './helpers.js';
import { COUNT, addCondition, exits, issueOf, put, seedProject, statusOf } from './support/conditions.js';

afterAll(cleanupBoards);

let paths: BoardPaths;
beforeEach(() => {
  paths = seedProject();
});

const slow = (ms: number, code: number): string => `node -e "setTimeout(()=>process.exit(${code}),${ms})"`;

describe('the MCP tools', () => {
  async function connect(options: { readOnly?: boolean; checkWaitMs?: number } = {}): Promise<Client> {
    const server = createMcpServer(paths, { user: 'RS-1', ...options });
    const client = new Client({ name: 'test', version: '1.0.0' });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
    return client;
  }

  async function call(client: Client, name: string, args: Record<string, unknown>) {
    const result = (await client.callTool({ name, arguments: args })) as { content: { text: string }[]; isError?: boolean };
    const text = result.content[0]!.text;
    return { error: result.isError === true, text, data: (text.startsWith('{') ? JSON.parse(text) : {}) as Record<string, any> };
  }

  it('adds a condition that waits for a person, and refuses to start until then', async () => {
    const client = await connect();
    const saved = await call(client, 'save_condition', { issue: 'LP-4', id: 'a', kind: 'command', run: exits(0) });
    expect(saved.data).toMatchObject({ approved: false });
    expect(saved.data.note).toMatch(/lpm conditions approve LP-4 a/);
    const refused = await call(client, 'start_task', { id: 'LP-4' });
    expect(refused).toMatchObject({ error: true });
    expect(refused.text).toMatch(/Nobody on this computer approved/);
    expect(statusOf(paths, 'LP-4')).toBe('backlog');

    approveConditions(reload(paths), 'LP-4');
    expect((await call(client, 'start_task', { id: 'LP-4' })).data).toMatchObject({ started: 'LP-4', baselines: ['LP-4'] });
    expect((await call(client, 'save_condition', { issue: 'LP-4', id: 'b', kind: 'command', run: 'x' })).text).toMatch(/has started/);
    expect((await call(client, 'remove_condition', { issue: 'LP-4', condition: 'a' })).text).toMatch(/has started/);
    expect((await call(client, 'get_document', { id: 'LP-4' })).data).toMatchObject({
      conditions: [{ id: 'a', approved: true }],
      unverified: false,
    });
  });

  it('closes with finish_task only when the conditions pass, and then writes the comment', async () => {
    const client = await connect();
    addCondition(paths, 'LP-4', { id: 'count', kind: 'measure', run: COUNT, increases_by: 1 });
    await call(client, 'start_task', { id: 'LP-4' });
    const refused = await call(client, 'finish_task', { id: 'LP-4', comment: 'All done.' });
    expect(refused.data).toMatchObject({ complete: false, conditions: [{ id: 'count', result: 'failed' }] });
    expect(listComments(reload(paths), 'LP-4')).toEqual([]);

    put(paths, 'count.txt', '142\n');
    expect((await call(client, 'check_conditions', { id: 'LP-4' })).data).toMatchObject({ complete: true });
    expect(statusOf(paths, 'LP-4')).toBe('in_progress');
    const finished = await call(client, 'finish_task', { id: 'LP-4', comment: 'All done.' });
    expect(finished.data).toMatchObject({ finished: 'LP-4', status: 'done' });
    expect(listComments(reload(paths), 'LP-4').map((comment) => comment.body)).toEqual(['All done.']);
  });

  it('replies before a slow check ends, and returns the result on the next call', async () => {
    const client = await connect({ checkWaitMs: 100 });
    addCondition(paths, 'LP-4', { id: 'slow', kind: 'command', run: slow(1200, 0) });
    expect((await call(client, 'finish_task', { id: 'LP-4' })).data).toMatchObject({ running: true });
    expect(statusOf(paths, 'LP-4')).not.toBe('done');
    await expect
      .poll(async () => (await call(client, 'finish_task', { id: 'LP-4' })).data.finished, { timeout: 20_000, interval: 200 })
      .toBe('LP-4');
  });

  it('verifies a status that update_document writes', async () => {
    const client = await connect();
    addCondition(paths, 'LP-4', { id: 'a', kind: 'command', run: exits(1) });
    const reverted = await call(client, 'update_document', { id: 'LP-4', status: 'done' });
    expect(reverted.data.conditions).toMatchObject({ outcome: 'reverted', status: 'backlog' });
    expect(statusOf(paths, 'LP-4')).toBe('backlog');
  });

  it('offers no override, and a read-only server has none of the tools', async () => {
    const tools = (await (await connect()).listTools()).tools;
    for (const tool of tools) expect(Object.keys(tool.inputSchema.properties ?? {})).not.toContain('override');
    const names = (await (await connect({ readOnly: true })).listTools()).tools.map((tool) => tool.name);
    expect(names.filter((name) => name.includes('condition'))).toEqual([]);
  });
});

describe('lpm queue agent', () => {
  const STATS = { model: null, effort: null, tools: [], wallMs: 1, tokens: null, cost: null };
  const OPTIONS: LoopOptions = {
    maxTasks: Infinity,
    includeUnassigned: false,
    includeParked: false,
    commit: 'task',
    dryRun: false,
    scope: null,
    today: '2026-08-10',
  };

  function loop(work: (id: string) => void = () => {}) {
    const ran: string[] = [];
    const commits: string[] = [];
    const runner: PiRunner = async (request) => {
      ran.push(request.issue.id);
      work(request.issue.id);
      return { completed: true, summary: 'I finished it.', stats: STATS };
    };
    const git: GitDriver = {
      hasChanges: () => true,
      commitAll: (_cwd, message) => {
        commits.push(message);
        return 'sha';
      },
    };
    const run = () => runAgentQueue(paths, 'RS-1', OPTIONS, { runner, git, now: () => '2026-08-10T00:00:00.000Z' });
    return { ran, commits, run };
  }

  it('flags an issue whose conditions fail, commits nothing for it and continues', async () => {
    addCondition(paths, 'LP-4', { id: 'count', kind: 'measure', run: COUNT, increases_by: 1 });
    const { ran, commits, run } = loop();
    const report = await run();
    expect(ran).toEqual(['LP-4', 'LP-5']);
    expect(report.steps[0]).toMatchObject({ id: 'LP-4', completed: false, flagReason: 'help', committed: null });
    expect(commits.some((message) => message.startsWith('LP-4'))).toBe(false);
    const { board, issue } = issueOf(paths, 'LP-4');
    expect(issue).toMatchObject({ status: 'in_progress', flag: 'help' });
    const said = listComments(board, 'LP-4').map((comment) => comment.body).join('\n');
    expect(said).toMatch(/141 at the start, 141 now, 142 needed/);
    expect(said).toMatch(/I finished it/);
  });

  it('closes an issue whose conditions pass', async () => {
    addCondition(paths, 'LP-4', { id: 'count', kind: 'measure', run: COUNT, increases_by: 1 });
    const { commits, run } = loop((id) => {
      if (id === 'LP-4') put(paths, 'count.txt', '142\n');
    });
    expect((await run()).steps[0]).toMatchObject({ id: 'LP-4', completed: true });
    expect(statusOf(paths, 'LP-4')).toBe('done');
    expect(commits[0]).toMatch(/^LP-4/);
  });

  it('flags an issue that cannot start, without a run of the agent', async () => {
    addCondition(paths, 'LP-4', { id: 'a', kind: 'command', run: exits(0) }, false);
    const { ran, run } = loop();
    await run();
    expect(ran).toEqual(['LP-5']);
    expect(issueOf(paths, 'LP-4').issue).toMatchObject({ status: 'backlog', flag: 'help', assignee: 'RS-1' });
    expect(listComments(reload(paths), 'LP-4')[0]!.body).toMatch(/lpm conditions approve LP-4/);
  });

  it('settles an issue that somebody closed by hand before it takes a task', async () => {
    addCondition(paths, 'LP-4', { id: 'a', kind: 'command', run: exits(0) });
    const board = reload(paths);
    linkIssue(board, findIssue(board, 'LP-5')!, { dependsOn: ['LP-4'] });
    const { issue } = issueOf(paths, 'LP-4');
    writeFileSync(issue.file, readFileSync(issue.file, 'utf8').replace(/^status: .*$/m, 'status: done'));
    const { ran, run } = loop();
    await run();
    // The conditions passed, so the issue is not worked again and its dependent is free.
    expect(ran[0]).toBe('LP-5');
    expect(ran).not.toContain('LP-4');
  });

  it('tries an issue with an unapproved command one time, and ends', async () => {
    addCondition(paths, 'LP-4', { id: 'a', kind: 'command', run: exits(0) }, false);
    const { board, issue } = issueOf(paths, 'LP-4');
    moveNode(board, issue, { status: 'done' });
    const { ran, run } = loop();
    await run();
    expect(ran).not.toContain('LP-4');
    expect(statusOf(paths, 'LP-4')).toBe('done');
  });
});

describe('a push of the web app', () => {
  it('runs the conditions in the background and reverts a failure', async () => {
    addCondition(paths, 'LP-4', { id: 'a', kind: 'command', run: exits(1) });
    addCondition(paths, 'LP-5', { id: 'a', kind: 'command', run: exits(0) });
    const running = await startBoardServer(paths, { port: 0, serveApp: false });
    try {
      const view = (await (
        await fetch(`${running.url}/api/views`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ name: 'v' }),
        })
      ).json()) as { id: string };
      const update = (id: string) => ({ kind: 'update', id, nodeKind: 'issue', patch: { status: 'done' } });
      const response = await fetch(`${running.url}/api/views/${view.id}/push`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ view: { ...view, changes: [update('LP-4'), update('LP-5')] } }),
      });
      expect(response.status).toBe(200);
      const pushed = (await response.json()) as { board: { issues: { id: string; status: string }[] } };
      // The answer does not wait for the commands.
      expect(pushed.board.issues.find((issue) => issue.id === 'LP-4')!.status).toBe('done');
      await settleVerification(paths);
      expect(statusOf(paths, 'LP-4')).toBe('backlog');
      const { board, issue } = issueOf(paths, 'LP-5');
      expect(issue.status).toBe('done');
      expect(readIssueConditions(board, issue)!.hasRecord).toBe(true);
    } finally {
      await new Promise((resolve) => running.server.close(resolve));
    }
  });
});

describe('the command line', () => {
  const CLI = path.resolve('dist/cli/index.js');
  function lpm(...args: string[]) {
    const result = spawnSync(process.execPath, [CLI, ...args], {
      cwd: paths.root,
      encoding: 'utf8',
      env: { ...process.env, NO_COLOR: '1', LPM_BOARD_PATH: '', LPM_USER: '' },
    });
    return { code: result.status, out: result.stdout, all: result.stdout + result.stderr };
  }

  it('goes from the first condition to the close', () => {
    setCurrentUser(reload(paths), 'RS-1');
    expect(lpm('conditions', 'add', 'LP-4', 'guide', '--changed', 'docs/guide.md').code).toBe(0);
    expect(lpm('conditions', 'add', 'LP-4', 'count', '--run', COUNT, '--increases-by', '3').code).toBe(0);
    expect(lpm('conditions', 'edit', 'LP-4', 'count', '--increases-by', '1', '--title', 'More tests').code).toBe(0);
    expect(lpm('conditions', 'list', 'LP-4').out).toMatch(/More tests[\s\S]*increases by at least 1/);
    expect(lpm('task', 'start', 'LP-4').out).toMatch(/baseline +written for LP-4/);

    const early = lpm('task', 'done', 'LP-4');
    expect(early.code).toBe(1);
    expect(early.out).toMatch(/0 of 2 conditions passed/);
    expect(lpm('conditions', 'check', 'LP-4').code).toBe(1);

    put(paths, 'docs/guide.md', 'more\n');
    put(paths, 'count.txt', '142\n');
    const report = JSON.parse(lpm('conditions', 'check', 'LP-4', '--json').out) as { complete: boolean };
    expect(report.complete).toBe(true);
    const done = lpm('task', 'done', 'LP-4');
    expect(done.code).toBe(0);
    expect(done.out).toMatch(/Done LP-4/);
  });

  it('reverts `lpm move`, and overrides only with a comment', () => {
    setCurrentUser(reload(paths), 'RS-1');
    addCondition(paths, 'LP-4', { id: 'a', kind: 'command', run: exits(1) });
    const moved = lpm('move', 'LP-4', '--status', 'done');
    expect(moved.code).toBe(1);
    expect(moved.out).toMatch(/Reverted LP-4/);
    expect(statusOf(paths, 'LP-4')).toBe('backlog');
    expect(lpm('task', 'done', 'LP-4', '--override', 'a').code).toBe(1);
    expect(lpm('task', 'done', 'LP-4', '--comment', 'why').all).toMatch(/needs --override/);
    expect(lpm('task', 'done', 'LP-4', '--override', 'a', '--comment', 'why').code).toBe(0);
    expect(statusOf(paths, 'LP-4')).toBe('done');
  });

  it('reports a hand edit with `check`, runs nothing, and reverts it with `check --fix`', () => {
    addCondition(paths, 'LP-4', { id: 'a', kind: 'command', run: `node -e "require('fs').writeFileSync('ran','');process.exit(1)"` });
    const { issue } = issueOf(paths, 'LP-4');
    writeFileSync(issue.file, readFileSync(issue.file, 'utf8').replace(/^status: .*$/m, 'status: done'));
    expect(lpm('check').out).toMatch(/its conditions did not pass/);
    expect(existsSync(path.join(paths.root, 'ran'))).toBe(false);
    expect(lpm('check', '--fix').out).toMatch(/Reverted LP-4/);
    expect(statusOf(paths, 'LP-4')).toBe('backlog');
  });
});
