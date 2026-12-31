import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readlinkSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DELETED_DIGEST } from '../../shared/conditions.js';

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

/** Run git and return its output unchanged, or null when it fails. For lists that can be long. */
function gitRaw(cwd: string, args: string[]): string | null {
  try {
    return execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      maxBuffer: 256 * 1024 * 1024,
    });
  } catch {
    return null;
  }
}

/**
 * The commit that the work tree of `dir` is on, or null outside a repository.
 * A repository without a commit gives the empty tree, so that a comparison with
 * the result reports each file as new.
 */
export function gitHead(dir: string): string | null {
  if (!isGitRepo(dir)) return null;
  return git(dir, ['rev-parse', '--verify', '-q', 'HEAD']) ?? git(dir, ['hash-object', '-t', 'tree', '--stdin']);
}

/** The branch that the work tree of `dir` is on. Null outside a repository, or when no branch is checked out. */
export function gitBranch(dir: string): string | null {
  return git(dir, ['branch', '--show-current']) || null;
}

/** True when the repository of `dir` has the commit or tree `ref`. The empty tree always exists. */
export function gitHasTree(dir: string, ref: string): boolean {
  return git(dir, ['rev-parse', '--verify', '-q', `${ref}^{tree}`]) !== null;
}

/** The SHA-256 digest of a file, `deleted` when it does not exist, or its size and time when it cannot be read. */
function digestOfPath(file: string): string {
  try {
    const stats = lstatSync(file, { throwIfNoEntry: false });
    if (!stats) return DELETED_DIGEST;
    try {
      const content = stats.isSymbolicLink() ? readlinkSync(file) : readFileSync(file);
      return createHash('sha256').update(content).digest('hex');
    } catch {
      // A submodule folder, or a file too large to read whole.
      return `${stats.size}:${Math.trunc(stats.mtimeMs)}`;
    }
  } catch {
    return DELETED_DIGEST;
  }
}

/**
 * Each file below `dir` that is different from `ref` now, committed or not,
 * with its digest. A path is relative to `dir`, with forward slashes. A
 * deleted file has the digest `deleted`. A renamed file is one deleted file
 * and one new file. Files that git ignores, and every file below one of the
 * folders `without`, are left out. Null when git cannot answer.
 */
export function gitDifferences(dir: string, ref: string, without: readonly string[]): Map<string, string> | null {
  const tracked = gitRaw(dir, ['diff', '--name-only', '--no-renames', '--no-ext-diff', '--relative', '-z', ref, '--']);
  const untracked = gitRaw(dir, ['ls-files', '--others', '--exclude-standard', '-z']);
  if (tracked === null || untracked === null) return null;

  const real = (folder: string): string => {
    try {
      return realpathSync(folder);
    } catch {
      return path.resolve(folder);
    }
  };
  const base = real(dir);
  const excluded = without
    .map((folder) => path.relative(base, real(folder)).split(path.sep).join('/'))
    .filter((relative) => relative && !relative.startsWith('..') && !path.isAbsolute(relative));

  const found = new Map<string, string>();
  for (const file of new Set(`${tracked}${untracked}`.split('\0'))) {
    if (!file || excluded.some((folder) => file === folder || file.startsWith(`${folder}/`))) continue;
    found.set(file, digestOfPath(path.join(dir, file)));
  }
  return found;
}
