import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { BoardPaths } from '../src/core/index.js';
import {
  approveActions,
  buildInstructions,
  checkBoard,
  copyActions,
  enableAutoActions,
  actionsFilePath,
  readIssueActions,
  runActions,
  saveAction,
  settleAutoActions,
  writeContextTemplate,
} from '../src/core/index.js';
import type { ActionInputDto, ActionRunDto, ActionWorkspaceDto } from '../src/shared/index.js';
import { actionToRecord, parseAction } from '../src/shared/index.js';
import { createMcpServer } from '../src/mcp/index.js';
import { createBoardServer } from '../src/server/index.js';
import { cleanupBoards, reload } from './helpers.js';
import { commitAll, git, issueOf, seedProject } from './support/conditions.js';

// `run_in: workspace`: the command of an action runs in the folder of the work.
// The numbers in the names are the acceptance criteria of part 1 of
// docs/proposals/agents-in-worktrees.md.
const CLI = fileURLToPath(new URL('../dist/cli/index.js', import.meta.url));
const PWD = 'node -e "console.log(process.cwd())"';
const DUE = { source: 'self' as const, status: ['backlog'] };

const made: string[] = [];

afterAll(() => {
  cleanupBoards();
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

function add(paths: BoardPaths, id: string, input: Partial<ActionInputDto> & { id: string }, approve = true): void {
  saveAction(reload(paths), id, { when: DUE, run: PWD, ...input }, { as: 'create', approve });
}

function held(paths: BoardPaths, id: string) {
  const { board, issue } = issueOf(paths, id);
  return readIssueActions(board, issue)!;
}

function lpm(cwd: string, ...args: string[]): { status: number; stdout: string; all: string } {
  const result = spawnSync(process.execPath, [CLI, ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, NO_COLOR: '1', LPM_BOARD_PATH: '', LPM_USER: '' },
  });
  return { status: result.status ?? 1, stdout: result.stdout, all: result.stdout + result.stderr };
}

function ok(cwd: string, ...args: string[]): string {
  const run = lpm(cwd, ...args);
  if (run.status !== 0) throw new Error(`lpm ${args.join(' ')} failed:\n${run.all}`);
  return run.stdout;
}

describe('the definition', () => {
  const base = { id: 'report', when: { status: 'done' } };

  it('defaults to the project folder, and writes only the other value', () => {
    const project = parseAction({ ...base, run: 'x' });
    expect(project.action?.runIn).toBe('project');
    expect(actionToRecord(project.action!)).not.toHaveProperty('run_in');
    const workspace = parseAction({ ...base, run: 'x', run_in: 'workspace' });
    expect(workspace.problems).toEqual([]);
    expect(actionToRecord(workspace.action!)).toMatchObject({ run_in: 'workspace', run: 'x' });
  });

  it('refuses an auto action, an action without a command and an unknown folder', () => {
    expect(parseAction({ ...base, run: 'x', run_in: 'workspace', mode: 'auto' }).problems.join()).toMatch(/needs "mode: manual"/);
    expect(parseAction({ ...base, run: 'x', run_in: 'project', mode: 'auto' }).problems).toEqual([]);
    expect(parseAction({ ...base, prompt: 'x', run_in: 'workspace' }).problems.join()).toMatch(/"run_in" needs a "run"/);
    expect(parseAction({ ...base, run: 'x', run_in: 'worktree' }).problems.join()).toMatch(/must be project or workspace/);
  });

  it('names an unknown key', () => {
    expect(parseAction({ ...base, run: 'x', run_im: 'workspace' }).problems.join()).toMatch(/Unknown key "run_im"/);
  });
});

describe('on a board', () => {
  let paths: BoardPaths;
  let other: string;

  beforeEach(() => {
    paths = seedProject({ gates: false });
    other = path.join(paths.root, 'work');
    mkdirSync(other);
  });

  it('fires only when the run names the issue (9)', async () => {
    add(paths, 'LP-4', { id: 'report', run_in: 'workspace', prompt: 'Read the report.' });
    add(paths, 'LP-4', { id: 'plain' });
    const [report, plain] = await runActions(reload(paths));
    expect(report).toMatchObject({ outcome: 'needs_issue', folder: null, prompt: null });
    expect(plain).toMatchObject({ outcome: 'ok', folder: paths.root });
    expect(held(paths, 'LP-4').actions.map((entry) => entry.state)).toEqual(['due', 'done']);

    const [run] = await runActions(reload(paths), { issue: 'LP-4', workspace: other });
    expect(run).toMatchObject({ outcome: 'ok', folder: other, prompt: 'Read the report.' });
    expect(run!.output.trim()).toBe(realpathSync(other));
  });

  it('asks for the issue before it asks for an approval', async () => {
    add(paths, 'LP-4', { id: 'report', run_in: 'workspace' }, false);
    expect((await runActions(reload(paths))).map((run) => run.outcome)).toEqual(['needs_issue']);
    expect((await runActions(reload(paths), { issue: 'LP-4' })).map((run) => run.outcome)).toEqual(['approval']);
  });

  it('refuses a workspace without an issue (11), and ignores it for the project folder', async () => {
    add(paths, 'LP-4', { id: 'plain' });
    await expect(runActions(reload(paths), { workspace: other })).rejects.toThrow('A workspace needs the issue');
    const [run] = await runActions(reload(paths), { issue: 'LP-4', workspace: other });
    expect(run!.folder).toBe(paths.root);
  });

  it('writes the folder in the run log (8)', async () => {
    add(paths, 'LP-4', { id: 'report', run_in: 'workspace' });
    add(paths, 'LP-4', { id: 'plain' });
    await runActions(reload(paths), { issue: 'LP-4', workspace: other });
    const { log } = held(paths, 'LP-4');
    expect(log).toContain(`- Folder: ${other}\n`);
    expect(log).toContain(`- Folder: ${paths.root}\n`);
  });

  it('does not fire an action with an unknown key, and the check names the key (13)', async () => {
    const file = actionsFilePath(issueOf(paths, 'LP-4').issue.dir);
    writeFileSync(file, `---\nactions:\n  - id: report\n    run_im: workspace\n    when: { status: backlog }\n    run: ${JSON.stringify(PWD)}\n---\n`);
    approveActions(reload(paths), 'LP-4');
    expect(await runActions(reload(paths), { issue: 'LP-4' })).toEqual([]);
    expect(checkBoard(reload(paths)).map((problem) => problem.message).join('\n')).toMatch(/action "report": Unknown key "run_im"/);
  });

  it('keeps the key on a copy (7)', () => {
    add(paths, 'LP-4', { id: 'report', run_in: 'workspace' });
    copyActions(reload(paths), 'LP-4', 'LP-5');
    expect(held(paths, 'LP-5').actions[0]!.action.runIn).toBe('workspace');
  });

  it('never fires in the auto pass', async () => {
    add(paths, 'LP-4', { id: 'report', run_in: 'workspace' });
    const stop = enableAutoActions();
    try {
      add(paths, 'LP-5', { id: 'other', when: { source: 'self', status: ['done'] } });
      expect(await settleAutoActions()).toEqual([]);
    } finally {
      stop();
    }
  });

  it('lists the actions that did not fire in the brief, with any layout (12)', async () => {
    const brief = (): string => {
      const { board, issue } = issueOf(paths, 'LP-4');
      return buildInstructions(board, issue).text;
    };
    const before = brief();
    add(paths, 'LP-4', { id: 'plain' });
    expect(brief()).toBe(before);

    // A command of its own, because the approval of `plain` covers the same text.
    add(paths, 'LP-4', { id: 'report', title: 'Save a report', run_in: 'workspace', run: `${PWD} report` }, false);
    const line = '- **Save a report**, when this issue is backlog: `lpm actions run LP-4 report`.';
    expect(brief()).toContain(`${line} A person must approve this command first.`);

    writeContextTemplate(paths, 'user_story', '# <%= issue.id %>\n', true);
    expect(brief()).toContain(line);
    writeContextTemplate(paths, 'user_story', '<% for (const a of workspace_actions) { %>\n* <%= a.command %>\n<% } %>\n', true);
    expect(brief()).toBe('* lpm actions run LP-4 report\n');

    approveActions(reload(paths), 'LP-4');
    await runActions(reload(paths), { issue: 'LP-4', action: 'report', workspace: other });
    expect(brief()).not.toContain('lpm actions run');
  });

  it('has the key and the outcome in the MCP tools', async () => {
    const server = createMcpServer(paths, { user: null });
    const client = new Client({ name: 'test', version: '1.0.0' });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
    const call = async (name: string, args: Record<string, unknown>) => {
      const result = (await client.callTool({ name, arguments: args })) as { content: { text: string }[] };
      return result.content[0]!.text;
    };
    await call('save_action', { issue: 'LP-4', id: 'report', when: DUE, run: PWD, run_in: 'workspace' });
    expect(held(paths, 'LP-4').actions[0]!.action.runIn).toBe('workspace');
    approveActions(reload(paths), 'LP-4');
    const runsOf = async (args: Record<string, unknown>): Promise<ActionRunDto[]> =>
      (JSON.parse(await call('run_actions', args)) as { runs: ActionRunDto[] }).runs;
    expect((await runsOf({}))[0]!.outcome).toBe('needs_issue');
    // This process does not run in a worktree of the board, so the folder is the project folder.
    expect((await runsOf({ issue: 'LP-4' }))[0]).toMatchObject({ outcome: 'ok', folder: paths.root });
    await client.close();
  });

  it('serves the folder and its branch, which the web app shows before a run (14)', async () => {
    git(paths.root, 'checkout', '-q', '-b', 'trunk');
    add(paths, 'LP-4', { id: 'report', run_in: 'workspace' });
    const server = createBoardServer(paths, { serveApp: false });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      const get = async <T>(route: string, method = 'GET'): Promise<T> => {
        const reply = await fetch(new URL(route, url), { method, headers: { 'content-type': 'application/json' }, body: method === 'POST' ? '{}' : undefined });
        return (await reply.json()) as T;
      };
      expect(await get<ActionWorkspaceDto>('/api/actions/workspace')).toEqual({ folder: paths.root, branch: 'trunk' });
      expect((await get<{ runs: ActionRunDto[] }>('/api/actions/run', 'POST')).runs[0]!.outcome).toBe('needs_issue');
      expect(held(paths, 'LP-4').actions[0]!.state).toBe('due');
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});

describe('from a git worktree', () => {
  let main: string;
  let worktree: string;

  /** A repository in a new folder, with a board in `folder` of it that git ignores. */
  function repository(folder = ''): { top: string; project: string } {
    const top = mkdtempSync(path.join(realpathSync(os.tmpdir()), 'lpm-action-wt-'));
    made.push(top);
    const repo = path.join(top, 'main');
    const project = path.join(repo, folder);
    mkdirSync(project, { recursive: true });
    writeFileSync(path.join(repo, '.gitignore'), '.lpm/\n');
    writeFileSync(path.join(project, 'readme.md'), 'app\n');
    git(repo, 'init', '-q');
    commitAll(repo);
    ok(project, 'init', '--local', '--no-git', '--no-omni', '--template', 'kanban', '--prefix', 'SH');
    ok(project, 'new', 'epic', 'Refunds');
    return { top, project };
  }

  beforeAll(() => {
    const { top, project } = repository();
    main = project;
    worktree = path.join(top, 'agent');
    git(main, 'worktree', 'add', '-q', '-b', 'agent', worktree);
    ok(worktree, 'worktree', 'link');
  });

  const DUE_FLAGS = ['--status', 'backlog', '--run', PWD];
  const runs = (cwd: string, ...args: string[]): ActionRunDto[] =>
    JSON.parse(ok(cwd, 'actions', 'run', ...args, '--json')) as ActionRunDto[];

  it('runs the command in the worktree, and other commands in the main checkout (1, 2)', () => {
    ok(main, 'actions', 'add', 'SH-1', 'here', ...DUE_FLAGS, '--run-in', 'workspace');
    ok(main, 'actions', 'add', 'SH-1', 'there', ...DUE_FLAGS);
    const found = runs(worktree, 'SH-1');
    expect(found.map((run) => run.output.trim())).toEqual([worktree, main]);
    expect(ok(main, 'actions', 'show', 'SH-1')).toMatch(/run in: workspace[\s\S]*run in: project/);
  });

  it('runs in the same subfolder of the worktree when the project is a subfolder (4)', () => {
    const { project } = repository('app');
    // The worktree is below the project folder, so it finds the board without a link.
    const agent = path.join(project, 'trees', 'agent');
    git(project, 'worktree', 'add', '-q', '-b', 'agent', agent);
    ok(project, 'actions', 'add', 'SH-1', 'here', ...DUE_FLAGS, '--run-in', 'workspace');
    ok(project, 'actions', 'add', 'SH-1', 'there', ...DUE_FLAGS);
    const found = runs(path.join(agent, 'app'), 'SH-1');
    expect(found.map((run) => run.output.trim())).toEqual([path.join(agent, 'app'), project]);
  });

  it('runs both in the main checkout when the run starts there (3)', () => {
    ok(main, 'actions', 'reset', 'SH-1');
    expect(runs(main, 'SH-1').map((run) => run.output.trim())).toEqual([main, main]);
  });

  it('reports a run without an issue, and prints nothing with --quiet (9, 10)', () => {
    ok(main, 'actions', 'reset', 'SH-1', 'here');
    expect(ok(worktree, 'actions', 'run', '--quiet', '--mode', 'manual')).toBe('');
    expect(ok(worktree, 'actions', 'run', '--quiet', '--json').trim()).toBe('[]');
    const told = ok(worktree, 'actions', 'run');
    expect(told).toContain('needs issue');
    expect(told).toContain('lpm actions run SH-1 here');
    expect(ok(worktree, 'actions', 'list', '--due')).toContain('here');
  });

  it('refuses --workspace without an issue, and a path that is not a folder (6, 11)', () => {
    const bare = lpm(worktree, 'actions', 'run', '--workspace', '.');
    expect(bare.status).toBe(1);
    expect(bare.all).toContain('A workspace needs the issue of the action');
    const file = lpm(worktree, 'actions', 'run', 'SH-1', '--workspace', 'readme.md');
    expect(file.status).toBe(1);
    expect(file.all).toContain('is not a folder');
    expect(runs(main, 'SH-1', '--workspace', worktree)[0]!.folder).toBe(worktree);
  });

  it('refuses --run-in workspace with --mode auto, and drops the folder with the command (5)', () => {
    const auto = lpm(main, 'actions', 'add', 'SH-1', 'auto', ...DUE_FLAGS, '--run-in', 'workspace', '--mode', 'auto');
    expect(auto.status).toBe(1);
    expect(auto.all).toContain('needs "mode: manual"');
    ok(main, 'actions', 'edit', 'SH-1', 'here', '--run', '', '--prompt', 'Do it.');
    expect(ok(main, 'actions', 'show', 'SH-1')).not.toContain('run in: workspace');
  });
});
