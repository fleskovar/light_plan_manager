import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';

function git(cwd: string, args: string[]): string | null {
  try {
    return execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return null;
  }
}

export function isGitRepo(dir: string): boolean {
  return git(dir, ['rev-parse', '--is-inside-work-tree']) === 'true';
}

/** The root of the git work tree `dir` sits in, or null outside one. */
export function gitTopLevel(dir: string): string | null {
  const top = git(dir, ['rev-parse', '--show-toplevel']);
  return top ? path.resolve(top) : null;
}

/**
 * The main worktree of the git repository that `dir` sits in, or null outside
 * a repository. `git worktree list --porcelain` prints the main worktree
 * first. A bare repository has no main worktree, and the result is then null.
 */
export function gitMainWorktree(dir: string): string | null {
  const list = git(dir, ['worktree', 'list', '--porcelain']);
  if (!list) return null;
  const lines = list.split(/\r?\n/);
  const first = lines.findIndex((line) => line.startsWith('worktree '));
  if (first < 0) return null;
  for (let index = first + 1; index < lines.length && lines[index] !== ''; index += 1) {
    if (lines[index] === 'bare') return null;
  }
  return path.resolve(lines[first]!.slice('worktree '.length));
}

/** True when git tracks `file` in the repository of the folder that holds it. */
export function isTrackedByGit(file: string): boolean {
  return git(path.dirname(file), ['ls-files', '--error-unmatch', '--', path.basename(file)]) !== null;
}

/** True when git ignores `file` in the repository of the folder `cwd`. */
export function isIgnoredByGit(cwd: string, file: string): boolean {
  return git(cwd, ['check-ignore', '-q', '--', file]) !== null;
}

export function gitInit(dir: string): boolean {
  return git(dir, ['init']) !== null;
}

/** `Name <email>` from git config, falling back to the OS user. */
export function gitIdentity(cwd: string): string {
  const name = git(cwd, ['config', 'user.name']);
  const email = git(cwd, ['config', 'user.email']);
  if (name && email) return `${name} <${email}>`;
  if (name) return name;
  try {
    return os.userInfo().username;
  } catch {
    return 'unknown';
  }
}

/** ISO date of the commit that added `file`, if it is tracked. */
export function gitFileCreationDate(file: string): string | null {
  const dir = path.dirname(file);
  const out = git(dir, ['log', '--diff-filter=A', '--format=%aI', '-1', '--', file]);
  return out ? out.split('\n')[0]! : null;
}
