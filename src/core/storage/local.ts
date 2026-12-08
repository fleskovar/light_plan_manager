import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { writeFileAtomic } from './atomic.js';
import type { BoardPaths } from './paths.js';
import { isCentralBoard } from './central.js';
import { CREDENTIALS_FILE, LOCAL_FILE, LOCK_FILE, PROJECT_FILE, expandHome } from './paths.js';
import { WORKTREE_FILE } from './worktree.js';

/**
 * Per-checkout settings, kept in `.lpm/local.json` and deliberately not
 * committed: who is sitting at this machine is not a property of the board.
 * `.lpm/.gitignore` excludes the file; `ensureLocalIgnored` adds the entry to
 * boards created before this existed.
 */
export interface LocalSettings {
  /** Id of the resource driving the CLI, or null when nobody is set. */
  user: string | null;
  /**
   * Path to this developer's profile file, or null. Stored as it was given, so
   * a path relative to the board root survives the checkout moving; read
   * through `profileRef`, which is what resolves it.
   */
  profile: string | null;
  /**
   * The SHA-256 digests of the action commands that a person on this checkout
   * approved, in hex. The action runner runs a command only when its digest is
   * in this list. The list is per checkout because a command that arrived
   * through `lpm git pull` must not run before somebody here has read it.
   * `operations/actions.ts` writes it. @see docs/actions.md
   */
  approved_commands: string[];
}

const EMPTY: LocalSettings = { user: null, profile: null, approved_commands: [] };

/** Overrides the stored user; handy for CI and shared machines. */
export const USER_ENV_VAR = 'LPM_USER';
/** Overrides the stored profile path, for a shell that serves one developer. */
export const PROFILE_ENV_VAR = 'LPM_PROFILE';

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

export function readLocal(paths: BoardPaths): LocalSettings {
  try {
    const parsed = JSON.parse(readFileSync(paths.localPath, 'utf8')) as Partial<LocalSettings>;
    const approved = Array.isArray(parsed.approved_commands)
      ? parsed.approved_commands.filter((digest): digest is string => typeof digest === 'string')
      : [];
    return { user: text(parsed.user), profile: text(parsed.profile), approved_commands: approved };
  } catch {
    return { ...EMPTY, approved_commands: [] };
  }
}

export function writeLocal(paths: BoardPaths, settings: LocalSettings): void {
  // An empty list is left out, so a checkout that never approved a command keeps the file it had.
  const { approved_commands: approved, ...rest } = settings;
  const stored = approved.length ? { ...rest, approved_commands: approved } : rest;
  writeFileAtomic(paths.localPath, `${JSON.stringify(stored, null, 2)}\n`);
  ensureLocalIgnored(paths);
}

/**
 * Whoever the CLI should act as, as written (an id or a name — the caller
 * resolves it against the roster). The environment wins over the stored value.
 */
export function currentUserRef(paths: BoardPaths): string | null {
  const fromEnv = process.env[USER_ENV_VAR]?.trim();
  if (fromEnv) return fromEnv;
  return readLocal(paths).user;
}

/** Where a reference to a profile file came from, so the CLI can say. */
export type ProfileSource = 'env' | 'local';

/**
 * The profile file to use, as written, and where that answer came from. The
 * environment wins, so one shell can serve a different developer than the
 * checkout is set up for.
 */
export function profileRef(paths: BoardPaths): { ref: string; source: ProfileSource } | null {
  const fromEnv = process.env[PROFILE_ENV_VAR]?.trim();
  if (fromEnv) return { ref: fromEnv, source: 'env' };
  const stored = readLocal(paths).profile;
  return stored ? { ref: stored, source: 'local' } : null;
}

/**
 * A stored path, made absolute. `~` is expanded because a profile is a file a
 * developer keeps in their home directory as often as in the repository, and
 * anything relative is resolved against the board root rather than the cwd, so
 * `lpm` gives the same answer from any folder in the checkout.
 */
export function resolveProfilePath(paths: BoardPaths, ref: string): string {
  return path.resolve(paths.root, expandHome(ref));
}

/** Pattern for credential files under `.lpm/remotes/` — never commit these. */
const CREDENTIALS_PATTERN = 'remotes/*/credentials*';

/**
 * The entries `.lpm/.gitignore` must carry, each with the comment that
 * precedes it. One source of truth so the heal (`ensureLocalIgnored`) and the
 * check (`checkGitignore`) cannot drift about what belongs in the file.
 */
const IGNORED_ENTRIES: ReadonlyArray<{
  comment: string;
  entries: string[];
  /** The group applies only to the boards for which this returns true. Absent: every board. */
  appliesTo?: (paths: BoardPaths) => boolean;
}> = [
  { comment: '# Per-checkout settings (current user)', entries: [LOCAL_FILE] },
  {
    comment: '# Remote credentials (never commit these)',
    entries: [CREDENTIALS_FILE, CREDENTIALS_PATTERN],
  },
  {
    comment: '# Write lock, held only while a change is in flight',
    entries: [LOCK_FILE, `${LOCK_FILE}.stale.*`],
  },
  {
    // Only a central board has the file, so a local board is not asked for it.
    comment: '# The project folder of this central board (different on each computer)',
    entries: [PROJECT_FILE],
    appliesTo: isCentralBoard,
  },
  {
    // Only a board that `lpm worktree copy` wrote has the file.
    comment: '# The copy record of `lpm worktree copy` (paths of this computer)',
    entries: [WORKTREE_FILE],
    appliesTo: (paths) => existsSync(path.join(paths.lpmDir, WORKTREE_FILE)),
  },
];

/** The groups that this board must ignore. */
function entriesFor(paths: BoardPaths): typeof IGNORED_ENTRIES {
  return IGNORED_ENTRIES.filter((group) => group.appliesTo === undefined || group.appliesTo(paths));
}

/** The trimmed lines of a file, or [] when the file is absent. */
function linesOf(file: string): string[] {
  try {
    return readFileSync(file, 'utf8')
      .split(/\r?\n/)
      .map((line) => line.trim());
  } catch {
    return [];
  }
}

/**
 * The trimmed ignore lines of the board: `.gitignore`, and `.git/info/exclude`.
 * git reads both. The second file is never committed, so a clone that must
 * ignore one more file (`project.json` after `lpm git join --central`) can do
 * it there without changing a file of the shared board.
 */
function gitignoreLines(paths: BoardPaths): string[] {
  return [
    ...linesOf(path.join(paths.lpmDir, '.gitignore')),
    ...linesOf(path.join(paths.lpmDir, '.git', 'info', 'exclude')),
  ];
}

/**
 * Add `entries` to `.git/info/exclude` of the board repository, when the
 * board ignores none of them yet. Returns true if the file changed.
 */
export function excludeLocally(paths: BoardPaths, entries: string[]): boolean {
  const lines = gitignoreLines(paths);
  const missing = entries.filter((entry) => !lines.includes(entry));
  if (!missing.length) return false;
  const file = path.join(paths.lpmDir, '.git', 'info', 'exclude');
  mkdirSync(path.dirname(file), { recursive: true });
  const text = linesOf(file).join('\n');
  const separator = text === '' || text.endsWith('\n') ? '' : '\n';
  appendFileSync(file, `${separator}${missing.join('\n')}\n`, 'utf8');
  return true;
}

/**
 * The ignore entries this board's `.lpm/.gitignore` is still missing, in the
 * order they should appear. The read-only half of `ensureLocalIgnored`; the
 * check reports from this, and the fix calls the writer.
 */
export function missingIgnoredEntries(paths: BoardPaths): string[] {
  const lines = gitignoreLines(paths);
  const missing: string[] = [];
  for (const group of entriesFor(paths)) {
    for (const entry of group.entries) {
      if (!lines.includes(entry)) missing.push(entry);
    }
  }
  return missing;
}

/**
 * Add `local.json`, the credentials file, the write lock and remote credential
 * patterns to `.lpm/.gitignore`. Returns true if the file changed.
 */
export function ensureLocalIgnored(paths: BoardPaths): boolean {
  const file = path.join(paths.lpmDir, '.gitignore');
  let text = '';
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    // No .gitignore in the board yet; we create it below.
  }
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  // An entry in `.git/info/exclude` counts: git ignores the file either way.
  const ignored = gitignoreLines(paths);

  const additions: string[] = [];

  for (const group of entriesFor(paths)) {
    const missing = group.entries.filter((entry) => !ignored.includes(entry));
    if (missing.length === 0) continue;
    // A group written over two versions should not grow a second heading: the
    // comment is only added when it is not already in the file.
    if (!lines.includes(group.comment)) additions.push(group.comment);
    additions.push(...missing, '');
  }

  if (additions.length === 0) return false;

  const separator = text === '' ? '' : text.endsWith('\n') ? '' : '\n';
  appendFileSync(file, `${separator}${additions.join('\n')}`, 'utf8');
  return true;
}
