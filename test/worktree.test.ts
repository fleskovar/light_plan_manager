import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import {
  BOARD_ENV_VAR,
  BoardError,
  checkBoard,
  copyBoard,
  createIssue,
  digestOf,
  fileRole,
  findBoardPaths,
  linkCheckout,
  loadBoard,
  mainCheckoutOf,
  mergeBoards,
  planMerge,
  readCopyRecord,
  unlinkCheckout,
  updateNode,
  worktreeStatus,
  type BoardPaths,
} from '../src/core/index.js';
import { cleanupBoards, makeBoard, makeCentralBoard } from './helpers.js';

// `lpm worktree` gives a git worktree a board: a link to the board of another
// project folder, or a copy that `lpm worktree merge` brings back. These tests
// state how a link resolves, what a copy writes and how a merge decides each
// file. docs/worktrees.md describes the same rules.

const scratch: string[] = [];

function tempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  scratch.push(dir);
  return dir;
}

afterEach(() => {
  delete process.env[BOARD_ENV_VAR];
});

afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
  cleanupBoards();
});

function writeLink(checkout: string, project: string): void {
  mkdirSync(path.join(checkout, '.lpm'), { recursive: true });
  writeFileSync(path.join(checkout, '.lpm', 'config.yml'), `linked_project: ${JSON.stringify(project)}\n`, 'utf8');
}

function newProgram(paths: BoardPaths, title: string, dependsOn?: string[]): string {
  return createIssue(loadBoard(paths), { type: 'program', title, ...(dependsOn ? { dependsOn } : {}) }).id;
}

function retitle(paths: BoardPaths, id: string, input: { title: string }): void {
  const board = loadBoard(paths);
  updateNode(board, board.byId.get(id)!, input);
}

function titleOf(paths: BoardPaths, id: string): string | undefined {
  return loadBoard(paths).byId.get(id)?.title;
}

function errors(paths: BoardPaths): string[] {
  return checkBoard(loadBoard(paths))
    .filter((problem) => problem.level === 'error')
    .map((problem) => problem.message);
}

describe('a worktree link in .lpm/config.yml', () => {
  it('makes findBoardPaths return the board and the project folder of the linked project', () => {
    const main = makeBoard('scrum', 'LP');
    const checkout = tempDir('lpm-wt-');
    writeLink(checkout, main.root);

    const paths = findBoardPaths(checkout)!;
    expect(paths.lpmDir).toBe(main.lpmDir);
    expect(paths.root).toBe(main.root);
    expect(paths.linkedFrom).toBe(path.resolve(checkout));
  });

  it('follows the store pointer of a linked project to its central board', () => {
    const central = makeCentralBoard();
    const checkout = tempDir('lpm-wt-');
    writeLink(checkout, central.project);

    const paths = findBoardPaths(checkout)!;
    expect(paths.lpmDir).toBe(path.resolve(central.lpmDir));
    expect(paths.root).toBe(path.resolve(central.project));
  });

  it('is followed when LPM_BOARD_PATH names the linked checkout', () => {
    const main = makeBoard('scrum', 'LP');
    const checkout = tempDir('lpm-wt-');
    writeLink(checkout, main.root);
    process.env[BOARD_ENV_VAR] = checkout;

    expect(findBoardPaths()!.lpmDir).toBe(main.lpmDir);
  });

  it('fails when the linked project holds no board', () => {
    const checkout = tempDir('lpm-wt-');
    const empty = tempDir('lpm-empty-');
    writeLink(checkout, empty);

    expect(() => findBoardPaths(checkout)).toThrow(/which holds no board/);
  });

  it('fails when the linked project holds another link', () => {
    const main = makeBoard('scrum', 'LP');
    const middle = tempDir('lpm-wt-');
    const checkout = tempDir('lpm-wt-');
    writeLink(middle, main.root);
    writeLink(checkout, middle);

    expect(() => findBoardPaths(checkout)).toThrow(/which holds another link/);
  });
});

describe('linkCheckout and unlinkCheckout', () => {
  it('writes the link and a write in the checkout lands in the linked board', () => {
    const main = makeBoard('scrum', 'LP');
    const checkout = tempDir('lpm-wt-');

    const result = linkCheckout(checkout, main.root);
    expect(result.paths.lpmDir).toBe(main.lpmDir);
    const id = newProgram(findBoardPaths(checkout)!, 'Written from the worktree');
    expect(titleOf(main, id)).toBe('Written from the worktree');
  });

  it('names the project with the board when the named project is itself linked', () => {
    const main = makeBoard('scrum', 'LP');
    const first = tempDir('lpm-wt-');
    const second = tempDir('lpm-wt-');
    linkCheckout(first, main.root);

    expect(linkCheckout(second, first).project).toBe(main.root);
  });

  it('refuses a link from a project to its own board', () => {
    const main = makeBoard('scrum', 'LP');
    expect(() => linkCheckout(main.root, main.root)).toThrow(/cannot link to its own board/);
  });

  it('refuses a checkout with a board, and --replace refuses a copy with unmerged changes', () => {
    const main = makeBoard('scrum', 'LP');
    const checkout = tempDir('lpm-wt-');
    const copy = copyBoard(checkout, main.root).to;
    newProgram(copy, 'Not merged yet');

    expect(() => linkCheckout(checkout, main.root)).toThrow(/has a board of its own/);
    expect(() => linkCheckout(checkout, main.root, { replace: true })).toThrow(/changed files that no merge brought back/);

    mergeBoards(checkout);
    linkCheckout(checkout, main.root, { replace: true });
    expect(findBoardPaths(checkout)!.lpmDir).toBe(main.lpmDir);
    expect(existsSync(path.join(checkout, '.lpm', 'board'))).toBe(false);
  });

  it('removes the link and the empty .lpm folder', () => {
    const main = makeBoard('scrum', 'LP');
    const checkout = tempDir('lpm-wt-');
    linkCheckout(checkout, main.root);

    unlinkCheckout(checkout);
    expect(existsSync(path.join(checkout, '.lpm'))).toBe(false);
    expect(() => unlinkCheckout(checkout)).toThrow(BoardError);
  });
});

describe('copyBoard', () => {
  it('copies the board without the lock and the git folder, and writes the copy record', () => {
    const main = makeBoard('scrum', 'LP');
    newProgram(main, 'Existing');
    mkdirSync(path.join(main.lpmDir, '.git'));
    writeFileSync(path.join(main.lpmDir, '.git', 'HEAD'), 'ref: refs/heads/main\n');
    // A lock that `breakLock` renamed aside. A live `lock` file would block the copy.
    writeFileSync(`${main.lockPath}.stale.123`, '{}');
    const checkout = tempDir('lpm-wt-');

    const result = copyBoard(checkout, main.root, { now: new Date('2026-11-25T10:00:00Z') });
    const lpmDir = path.join(checkout, '.lpm');
    expect(result.to.lpmDir).toBe(lpmDir);
    expect(existsSync(path.join(lpmDir, '.git'))).toBe(false);
    expect(existsSync(path.join(lpmDir, 'lock.stale.123'))).toBe(false);
    expect(titleOf(result.to, 'LP-1')).toBe('Existing');

    const record = readCopyRecord(lpmDir)!;
    expect(record.source_project).toBe(main.root);
    expect(record.copied_at).toBe('2026-11-25T10:00:00.000Z');
    expect(record.ids).toContain('LP-1');
    expect(record.files['board/LP-1/_issue.md']).toBe(digestOf(readFileSync(path.join(lpmDir, 'board', 'LP-1', '_issue.md'))));
    expect(readFileSync(path.join(lpmDir, '.gitignore'), 'utf8')).toContain('worktree.json');
    expect(errors(result.to)).toEqual([]);
    expect(worktreeStatus(checkout).unmerged).toEqual([]);
  });

  it('refuses a target with a board, and keeps local.json of the target with --replace', () => {
    const main = makeBoard('scrum', 'LP');
    const checkout = tempDir('lpm-wt-');
    const copy = copyBoard(checkout, main.root).to;
    writeFileSync(copy.localPath, '{"user":"RS-9"}\n');

    expect(() => copyBoard(checkout, main.root)).toThrow(/has a board already/);
    copyBoard(checkout, main.root, { replace: true });
    expect(readFileSync(copy.localPath, 'utf8')).toBe('{"user":"RS-9"}\n');
  });

  it('replaces a worktree link in the target', () => {
    const main = makeBoard('scrum', 'LP');
    const checkout = tempDir('lpm-wt-');
    linkCheckout(checkout, main.root);

    const result = copyBoard(checkout, main.root);
    expect(findBoardPaths(checkout)!.lpmDir).toBe(result.to.lpmDir);
    expect(findBoardPaths(checkout)!.linkedFrom).toBeUndefined();
  });
});

describe('fileRole', () => {
  it('sorts the files of a board folder', () => {
    expect(fileRole('.git/HEAD')).toBe('machine');
    expect(fileRole('lock')).toBe('machine');
    expect(fileRole('worktree.json')).toBe('machine');
    expect(fileRole('project.json')).toBe('machine');
    expect(fileRole('board/LP-1/._issue.md.tmp.123.ab12cd34')).toBe('machine');
    expect(fileRole('local.json')).toBe('checkout');
    expect(fileRole('remotes/jira/credentials.json')).toBe('checkout');
    expect(fileRole('INDEX.md')).toBe('derived');
    expect(fileRole('state.json')).toBe('derived');
    expect(fileRole('config.yml')).toBe('document');
    expect(fileRole('board/LP-1/_issue.md')).toBe('document');
  });
});

describe('planMerge', () => {
  const bytes = (text: string): Buffer => Buffer.from(text, 'utf8');
  const files = (entries: Record<string, string>): Map<string, Buffer> =>
    new Map(Object.entries(entries).map(([name, text]) => [name, bytes(text)]));
  const base = { 'a.md': digestOf(bytes('a')), 'b.md': digestOf(bytes('b')), 'c.md': digestOf(bytes('c')) };

  it('takes the version of the side that changed a file', () => {
    const plan = planMerge(base, files({ 'a.md': 'a2', 'b.md': 'b', 'c.md': 'c' }), files({ 'a.md': 'a', 'b.md': 'b2', 'c.md': 'c' }));
    expect(plan.changed).toEqual(['a.md']);
    expect(plan.writes.get('a.md')!.toString()).toBe('a2');
    expect(plan.writes.has('b.md')).toBe(false);
    expect(plan.conflicts).toEqual([]);
  });

  it('adds and deletes what only the copy added and deleted', () => {
    const plan = planMerge(base, files({ 'a.md': 'a', 'b.md': 'b', 'n.md': 'new' }), files({ 'a.md': 'a', 'b.md': 'b', 'c.md': 'c' }));
    expect(plan.added).toEqual(['n.md']);
    expect(plan.deleted).toEqual(['c.md']);
    expect(plan.writes.get('c.md')).toBeNull();
  });

  it('keeps what only the target added and deleted', () => {
    const plan = planMerge(base, files({ 'a.md': 'a', 'b.md': 'b', 'c.md': 'c' }), files({ 'a.md': 'a', 'b.md': 'b', 'm.md': 'main' }));
    expect(plan.writes.size).toBe(0);
  });

  it('reports a file that both sides changed, and --prefer settles it', () => {
    const from = files({ 'a.md': 'ours', 'b.md': 'b', 'c.md': 'c2' });
    const into = files({ 'a.md': 'theirs', 'b.md': 'b' });
    expect(planMerge(base, from, into).conflicts).toEqual([
      { path: 'a.md', reason: 'both-changed' },
      { path: 'c.md', reason: 'deleted-in-into' },
    ]);
    expect(planMerge(base, from, into, 'from').writes.get('a.md')!.toString()).toBe('ours');
    expect(planMerge(base, from, into, 'into').writes.size).toBe(0);
  });

  it('without a record, adds new files and reports every difference', () => {
    const plan = planMerge(null, files({ 'a.md': 'ours', 'n.md': 'new' }), files({ 'a.md': 'theirs', 'm.md': 'main' }));
    expect(plan.added).toEqual(['n.md']);
    expect(plan.conflicts).toEqual([{ path: 'a.md', reason: 'both-added' }]);
  });

  it('leaves out the files that a merge does not compare', () => {
    const plan = planMerge({}, files({ 'INDEX.md': 'x', 'local.json': 'x', 'state.json': 'x' }), files({}));
    expect(plan.writes.size).toBe(0);
  });
});

describe('mergeBoards', () => {
  function copied(): { main: BoardPaths; checkout: string; copy: BoardPaths } {
    const main = makeBoard('scrum', 'LP');
    newProgram(main, 'Shared');
    const checkout = tempDir('lpm-wt-');
    return { main, checkout, copy: copyBoard(checkout, main.root).to };
  }

  it('brings the changes of the copy into the source and keeps the changes of the source', () => {
    const { main, checkout, copy } = copied();
    retitle(copy, 'LP-1', { title: 'Renamed in the copy' });
    const fromMain = newProgram(main, 'Added in main');

    const result = mergeBoards(checkout);
    expect(result.changed).toEqual(['board/LP-1/_issue.md']);
    expect(titleOf(main, 'LP-1')).toBe('Renamed in the copy');
    expect(titleOf(main, fromMain)).toBe('Added in main');
    expect(errors(main)).toEqual([]);
  });

  it('gives an id that both boards created a new id, in the copy and in the merged board', () => {
    const { main, checkout, copy } = copied();
    const ours = newProgram(copy, 'Made in the copy');
    const dependent = newProgram(copy, 'Waits for the copy', [ours]);
    const theirs = newProgram(main, 'Made in main');
    expect(ours).toBe(theirs);

    const result = mergeBoards(checkout);
    const renamed = result.renames.find((rename) => rename.from === ours)!.to;
    expect(renamed).not.toBe(ours);
    expect(titleOf(main, theirs)).toBe('Made in main');
    expect(titleOf(main, renamed)).toBe('Made in the copy');
    expect(titleOf(copy, renamed)).toBe('Made in the copy');
    const waits = loadBoard(main).issues.find((issue) => issue.title === 'Waits for the copy')!;
    expect(waits.depends_on).toEqual([renamed]);
    expect(errors(main)).toEqual([]);
    expect(errors(copy)).toEqual([]);
    expect(dependent).not.toBe(renamed);
  });

  it('stops at a conflict and writes nothing, and --prefer settles it', () => {
    const { main, checkout, copy } = copied();
    retitle(copy, 'LP-1', { title: 'Copy title' });
    retitle(main, 'LP-1', { title: 'Main title' });

    const refused = mergeBoards(checkout);
    expect(refused.dryRun).toBe(true);
    expect(refused.conflicts).toEqual([{ path: 'board/LP-1/_issue.md', reason: 'both-changed' }]);
    expect(titleOf(main, 'LP-1')).toBe('Main title');

    mergeBoards(checkout, undefined, { prefer: 'from' });
    expect(titleOf(main, 'LP-1')).toBe('Copy title');
  });

  it('writes nothing in a dry run', () => {
    const { main, checkout, copy } = copied();
    newProgram(copy, 'Only in the copy');
    const before = readFileSync(main.indexPath, 'utf8');

    const result = mergeBoards(checkout, undefined, { dryRun: true });
    expect(result.added).toEqual(['board/LP-2/_issue.md']);
    expect(loadBoard(main).byId.has('LP-2')).toBe(false);
    expect(readFileSync(main.indexPath, 'utf8')).toBe(before);
  });

  it('brings only the newer changes in a second merge, and does not undo a change of the source', () => {
    const { main, checkout, copy } = copied();
    retitle(copy, 'LP-1', { title: 'First merge' });
    mergeBoards(checkout);
    retitle(main, 'LP-1', { title: 'Changed in main after the merge' });
    const later = newProgram(copy, 'Second merge');

    const result = mergeBoards(checkout);
    expect(result.conflicts).toEqual([]);
    expect(titleOf(main, 'LP-1')).toBe('Changed in main after the merge');
    expect(titleOf(main, later)).toBe('Second merge');
    expect(mergeBoards(checkout).added).toEqual([]);
  });

  it('refuses a linked checkout, which has no board of its own', () => {
    const main = makeBoard('scrum', 'LP');
    const checkout = tempDir('lpm-wt-');
    linkCheckout(checkout, main.root);
    expect(() => mergeBoards(checkout)).toThrow(/it uses the board of/);
  });
});

function hasGit(): boolean {
  try {
    execFileSync('git', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

describe.skipIf(!hasGit())('in a git worktree', () => {
  function git(cwd: string, ...args: string[]): void {
    execFileSync('git', args, { cwd, stdio: 'ignore' });
  }

  function repoWithWorktree(): { main: string; worktree: string } {
    const parent = tempDir('lpm-git-');
    const main = path.join(parent, 'main');
    mkdirSync(main);
    git(main, 'init', '-q');
    git(main, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init');
    writeFileSync(path.join(main, '.gitignore'), '.lpm/\n');
    const worktree = path.join(parent, 'wt');
    git(main, 'worktree', 'add', '-q', worktree, '-b', 'feature');
    return { main, worktree };
  }

  it('finds the main checkout from the worktree and from the main checkout', () => {
    const { main, worktree } = repoWithWorktree();
    expect(mainCheckoutOf(worktree)!.toLowerCase()).toBe(path.resolve(main).toLowerCase());
    expect(mainCheckoutOf(main)!.toLowerCase()).toBe(path.resolve(main).toLowerCase());
    expect(worktreeStatus(worktree).isMain).toBe(false);
  });

  it('links and copies the board of the main checkout without --to and --from', () => {
    const { main, worktree } = repoWithWorktree();
    const board = makeBoardIn(main);

    linkCheckout(worktree);
    expect(findBoardPaths(worktree)!.lpmDir.toLowerCase()).toBe(board.lpmDir.toLowerCase());
    unlinkCheckout(worktree);

    const copy = copyBoard(worktree).to;
    newProgram(copy, 'In the worktree');
    mergeBoards(worktree);
    expect(loadBoard(board).issues.map((issue) => issue.title)).toContain('In the worktree');
  });
});

/** A board in an existing folder, made by moving the board of `makeBoard` there. */
function makeBoardIn(dir: string): BoardPaths {
  const made = makeBoard('scrum', 'LP');
  copyBoard(dir, made.root);
  rmSync(path.join(dir, '.lpm', 'worktree.json'));
  return findBoardPaths(dir)!;
}
