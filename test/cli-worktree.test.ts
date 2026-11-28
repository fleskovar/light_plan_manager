import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

// `lpm worktree` in a real git worktree: the hint when the worktree has no
// board, the link, the copy and the merge with its exit code (docs/worktrees.md).
const CLI = fileURLToPath(new URL('../dist/cli/index.js', import.meta.url));

const dirs: string[] = [];

afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

interface Run {
  status: number;
  all: string;
}

function lpmIn(dir: string, ...args: string[]): Run {
  const result = spawnSync(process.execPath, [CLI, ...args], {
    cwd: dir,
    encoding: 'utf8',
    env: { ...process.env, NO_COLOR: '1', LPM_BOARD_PATH: '', LPM_USER: '' },
  });
  return { status: result.status ?? 0, all: (result.stdout ?? '') + (result.stderr ?? '') };
}

function ok(dir: string, ...args: string[]): string {
  const run = lpmIn(dir, ...args);
  if (run.status !== 0) throw new Error(`lpm ${args.join(' ')} failed:\n${run.all}`);
  return run.all;
}

function hasGit(): boolean {
  try {
    execFileSync('git', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

/** A repository whose main checkout has a board in an ignored `.lpm/`, and one worktree. */
function repo(): { main: string; worktree: string } {
  const parent = mkdtempSync(path.join(os.tmpdir(), 'lpm-cli-wt-'));
  dirs.push(parent);
  const main = path.join(parent, 'main');
  mkdirSync(main);
  const git = (...args: string[]): void => {
    execFileSync('git', args, { cwd: main, stdio: 'ignore' });
  };
  git('init', '-q');
  writeFileSync(path.join(main, '.gitignore'), '.lpm/\n');
  git('add', '.gitignore');
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'init');
  ok(main, 'init', '--local', '--no-git', '--no-omni', '--prefix', 'WT');
  ok(main, 'new', 'program', 'Shared');
  const worktree = path.join(parent, 'wt');
  git('worktree', 'add', '-q', worktree, '-b', 'feature');
  return { main, worktree };
}

describe.skipIf(!hasGit())('lpm worktree', () => {
  it('names link and copy when a command in a worktree finds no board', () => {
    const { worktree } = repo();
    const run = lpmIn(worktree, 'check');
    expect(run.status).toBe(1);
    expect(run.all).toContain('This folder is a git worktree of');
    expect(run.all).toContain('lpm worktree link');
  });

  it('links the worktree to the board of the main checkout', () => {
    const { main, worktree } = repo();
    expect(ok(worktree, 'worktree', 'link')).toContain('Linked this checkout');
    expect(readFileSync(path.join(worktree, '.lpm', 'config.yml'), 'utf8')).toContain('linked_project:');
    ok(worktree, 'new', 'program', 'From the worktree');
    expect(ok(main, 'check')).toContain('valid');
    expect(readFileSync(path.join(main, '.lpm', 'INDEX.md'), 'utf8')).toContain('From the worktree');
    expect(ok(worktree, 'worktree')).toContain('linked');
  });

  it('copies the board, merges it back, and exits 1 on a conflict', () => {
    const { main, worktree } = repo();
    ok(worktree, 'worktree', 'copy');
    ok(worktree, 'set', 'WT-1', '--title', 'Copy title');
    ok(main, 'set', 'WT-1', '--title', 'Main title');

    const refused = lpmIn(worktree, 'worktree', 'merge');
    expect(refused.status).toBe(1);
    expect(refused.all).toContain('conflict  board/WT-1/_issue.md');
    expect(refused.all).toContain('Nothing was written');

    expect(ok(worktree, 'worktree', 'merge', '--prefer', 'from')).toContain('Merged 1 files');
    expect(readFileSync(path.join(main, '.lpm', 'INDEX.md'), 'utf8')).toContain('Copy title');
  });

  it('refuses an unknown --prefer value', () => {
    const { worktree } = repo();
    ok(worktree, 'worktree', 'copy');
    const run = lpmIn(worktree, 'worktree', 'merge', '--prefer', 'mine');
    expect(run.status).toBe(1);
    expect(run.all).toContain('Unknown --prefer value');
  });
});
