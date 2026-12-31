import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { BoardPaths } from '../src/core/index.js';
import {
  buildInstructions,
  createIssue,
  createTemplate,
  findIssue,
  findRegistryTemplate,
  moveNode,
  parseConfigText,
  runActions,
  saveAction,
  workBranchOf,
  writeContextTemplate,
} from '../src/core/index.js';
import { branchNameProblem } from '../src/shared/index.js';
import { createMcpServer } from '../src/mcp/index.js';
import { toSnapshot } from '../src/sync/index.js';
import { cleanupBoards, makeBoard, reload } from './helpers.js';

// The work branch of an issue. The numbers in the names are the acceptance
// criteria of part 2 of docs/proposals/agents-in-worktrees.md.
const CLI = fileURLToPath(new URL('../dist/cli/index.js', import.meta.url));

afterAll(cleanupBoards);

/** The config text with a rule under one type. */
function withRule(text: string, type: string, rule: { name: string; base: string }): string {
  const key = new RegExp(`^  ${type}:\\n`, 'm');
  expect(text).toMatch(key);
  return text.replace(key, (line) => `${line}    branch:\n      name: ${JSON.stringify(rule.name)}\n      base: ${JSON.stringify(rule.base)}\n`);
}

function setRule(paths: BoardPaths, type: string, rule: { name: string; base: string }): void {
  writeFileSync(paths.configPath, withRule(readFileSync(paths.configPath, 'utf8'), type, rule));
}

/** program LP-1 > epic LP-2 > features LP-3 and LP-4. LP-3 > story LP-5 > sub-task LP-6. */
function seed(rule = true): BoardPaths {
  const paths = makeBoard('scrum', 'LP');
  createIssue(reload(paths), { type: 'program', title: 'Platform' });
  createIssue(reload(paths), { type: 'epic', title: 'Checkout', parentId: 'LP-1' });
  createIssue(reload(paths), { type: 'feature', title: 'Guest flow', parentId: 'LP-2' });
  createIssue(reload(paths), { type: 'feature', title: 'Refunds', parentId: 'LP-2' });
  createIssue(reload(paths), { type: 'user_story', title: 'Guest pays', parentId: 'LP-3' });
  createIssue(reload(paths), { type: 'sub_task', title: 'Form', parentId: 'LP-5' });
  if (rule) setRule(paths, 'feature', { name: 'feature/{id}', base: 'main' });
  return paths;
}

const branchOf = (paths: BoardPaths, id: string) => {
  const board = reload(paths);
  return workBranchOf(board, findIssue(board, id)!);
};

const brief = (paths: BoardPaths, id: string): string => {
  const board = reload(paths);
  return buildInstructions(board, findIssue(board, id)!, { today: '2026-08-10' }).text;
};

describe('workBranchOf', () => {
  it('returns the branch of the nearest issue with the key (1, 2, 3, 4)', () => {
    const paths = seed();
    const branch = { name: 'feature/LP-3', base: 'main' };
    for (const id of ['LP-3', 'LP-5', 'LP-6']) expect(branchOf(paths, id)).toEqual(branch);
    expect(branchOf(paths, 'LP-2')).toBeNull();
  });

  it('prefers the key of the issue itself (5)', () => {
    const paths = seed();
    setRule(paths, 'user_story', { name: 'story/{id}', base: 'develop' });
    expect(branchOf(paths, 'LP-5')).toEqual({ name: 'story/LP-5', base: 'develop' });
    expect(branchOf(paths, 'LP-6')).toEqual({ name: 'story/LP-5', base: 'develop' });
    expect(branchOf(paths, 'LP-3')!.name).toBe('feature/LP-3');
  });

  it('follows a story to a different feature (6)', () => {
    const paths = seed();
    const board = reload(paths);
    moveNode(board, findIssue(board, 'LP-5')!, { parentId: 'LP-4' });
    expect(branchOf(paths, 'LP-5')!.name).toBe('feature/LP-4');
  });

  it('returns null for a template (14)', () => {
    const paths = seed();
    const folder = (title: string, parentId?: string) => createTemplate(reload(paths), { type: 'folder', title, parentId }).id;
    // A template sits as deep as an issue of its type.
    const inner = folder('Inner', folder('Outer'));
    const made = createTemplate(reload(paths), { type: 'feature', title: 'A feature', parentId: inner });
    const board = reload(paths);
    expect(workBranchOf(board, findRegistryTemplate(board, made.id)!)).toBeNull();
  });
});

describe('the key in the config (7)', () => {
  const text = (): string => readFileSync(makeBoard('scrum', 'LP').configPath, 'utf8');
  const errors = (type: string, name: string, base = 'main'): string =>
    parseConfigText(withRule(text(), type, { name, base })).errors.join('\n');

  it('refuses a name without {id}, and names that git does not accept', () => {
    expect(errors('feature', 'feature/{id}')).toBe('');
    expect(errors('feature', 'work')).toMatch(/issue_types\.feature\.branch\.name: "work" must contain \{id\}, because/);
    expect(errors('feature', 'a..{id}')).toMatch(/must not contain "\.\."/);
    expect(errors('feature', '{id}.lock')).toMatch(/ends with "\.lock"/);
    expect(errors('feature', '{id}/{title}')).toMatch(/must use only letters/);
    expect(errors('feature', '{id}', '{parent}')).toMatch(/branch\.base: "\{parent\}" must use only letters/);
    expect(errors('person', '{id}')).toMatch(/resource_types\.person\.branch: only issue types/);
  });

  it('refuses each plain name that git refuses', () => {
    const names = ['main', 'a/b.c', 'v1.2', '-x', 'a..b', 'a.', 'a//b', '/a', 'a/', '.a', 'a/.b', 'x.lock', 'x.lock/y', 'HEAD', 'a b', 'a~b', 'a:b'];
    for (const name of names) {
      const git = spawnSync('git', ['check-ref-format', '--branch', name], { stdio: 'ignore' });
      // `check-ref-format` accepts HEAD, and `git branch HEAD` refuses it.
      const accepted = git.status === 0 && name !== 'HEAD';
      expect([name, branchNameProblem(name) === null]).toEqual([name, accepted]);
    }
  });
});

describe('where the branch appears', () => {
  let paths: BoardPaths;
  beforeAll(() => {
    paths = seed();
  });

  it('is in the brief, one time, with any layout (8, 12)', () => {
    const line = 'Branch: `feature/LP-3`, from `main`';
    expect(brief(paths, 'LP-5').split(line)).toHaveLength(2);
    expect(brief(paths, 'LP-2')).not.toContain('Branch:');

    const own = seed();
    writeContextTemplate(own, 'user_story', '# <%= issue.id %>\n', true);
    expect(brief(own, 'LP-5')).toBe(`# LP-5\n\n${line}\n`);
    writeContextTemplate(own, 'user_story', 'On <%= work_branch.name %>\n', true);
    expect(brief(own, 'LP-5')).toBe('On feature/LP-3\n');
  });

  it('is in the environment of an action, and empty without a branch', async () => {
    const own = seed();
    const run = 'node -e "console.log(JSON.stringify([process.env.LPM_ACTION_BRANCH, process.env.LPM_ACTION_BRANCH_BASE]))"';
    for (const id of ['LP-5', 'LP-2']) {
      saveAction(reload(own), id, { id: 'env', when: { status: ['backlog'] }, run }, { as: 'create', approve: true });
    }
    const outputs = Object.fromEntries((await runActions(reload(own))).map((entry) => [entry.issue, JSON.parse(entry.output)]));
    expect(outputs).toEqual({ 'LP-5': ['feature/LP-3', 'main'], 'LP-2': ['', ''] });
  });

  it('is in get_document', async () => {
    const server = createMcpServer(paths, { user: null });
    const client = new Client({ name: 'test', version: '1.0.0' });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
    const branch = async (id: string): Promise<unknown> => {
      const result = (await client.callTool({ name: 'get_document', arguments: { id } })) as { content: { text: string }[] };
      return (JSON.parse(result.content[0]!.text) as { branch?: unknown }).branch;
    };
    expect(await branch('LP-5')).toEqual({ name: 'feature/LP-3', base: 'main' });
    expect(await branch('LP-2')).toBeNull();
    await client.close();
  });

  it('is in the type that the web app reads, and only there', () => {
    const { types } = toSnapshot(reload(paths)).config;
    expect(types.feature!.branch).toEqual({ name: 'feature/{id}', base: 'main' });
    expect(types.epic).not.toHaveProperty('branch');
  });

  it('is what `lpm branch` prints, outside a git repository too (9, 10, 11)', () => {
    const lpm = (...args: string[]) => {
      const result = spawnSync(process.execPath, [CLI, 'branch', ...args], {
        cwd: paths.root,
        encoding: 'utf8',
        env: { ...process.env, NO_COLOR: '1', LPM_BOARD_PATH: '', LPM_USER: '' },
      });
      return { status: result.status, stdout: result.stdout, stderr: result.stderr };
    };
    expect(lpm('lp-5')).toEqual({ status: 0, stdout: 'feature/LP-3\n', stderr: '' });
    expect(JSON.parse(lpm('LP-5', '--json').stdout)).toEqual({ name: 'feature/LP-3', base: 'main' });
    const none = lpm('LP-2');
    expect(none).toMatchObject({ status: 1, stdout: '' });
    expect(none.stderr).toContain('LP-2 has no work branch');
    expect(lpm('LP-2', '--json')).toEqual({ status: 0, stdout: 'null\n', stderr: '' });
    expect(lpm('LP-99')).toMatchObject({ status: 1, stdout: '' });
  });
});
