import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { writeFileAtomic } from './atomic.js';
import { isLockFileName } from './lock.js';
import {
  CONFIG_FILE,
  CREDENTIALS_FILE,
  INDEX_FILE,
  LINK_KEY,
  LOCAL_FILE,
  LPM_DIR,
  PROJECT_FILE,
  STATE_FILE,
} from './paths.js';

/**
 * The files of the worktree features (`operations/worktree.ts`).
 *
 * - The link: `<checkout>/.lpm/config.yml` with the one key `linked_project`.
 *   The value is the absolute path of the project folder whose board the
 *   checkout uses. `paths.ts` reads it (`readProjectLink`).
 * - The copy record: `worktree.json` in a board folder that `lpm worktree copy`
 *   wrote. It names the source project and holds the SHA-256 digest of each
 *   board file at the time of the copy. `lpm worktree merge` reads it as the
 *   common base of a three-way merge.
 *
 * This module also sorts the files of a board folder into the groups that a
 * copy and a merge treat differently (`fileRole`).
 * @see docs/worktrees.md
 */

/** The copy record in a board folder that `lpm worktree copy` wrote. */
export const WORKTREE_FILE = 'worktree.json';

/** The content of `worktree.json`. */
export interface CopyRecord {
  /** The project folder that the board was copied from, and that a merge goes back to. */
  source_project: string;
  /** ISO time of the copy. */
  copied_at: string;
  /** ISO time of the last merge from this board, when there was one. */
  merged_at?: string;
  /** The id of each document at the time of the copy or of the last merge. */
  ids: string[];
  /** Board file (relative path, forward slashes) -> SHA-256 digest at that time. */
  files: Record<string, string>;
}

/** The text of a worktree link. A comment says what the file is, for a person who opens it. */
export function projectLinkText(project: string): string {
  return [
    '# This checkout uses the light-plan board of another project folder,',
    '# usually the main checkout of the same git repository. `lpm worktree`',
    '# shows it, and `lpm worktree unlink` removes this link.',
    `${LINK_KEY}: ${JSON.stringify(path.resolve(project))}`,
    '',
  ].join('\n');
}

/** Write the link `<checkout>/.lpm/config.yml` to the project folder `project`. */
export function writeProjectLink(checkout: string, project: string): string {
  const dir = path.join(checkout, LPM_DIR);
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, CONFIG_FILE);
  writeFileAtomic(file, projectLinkText(project));
  return file;
}

/** The copy record of the board folder `lpmDir`, or null when the folder has none or it does not parse. */
export function readCopyRecord(lpmDir: string): CopyRecord | null {
  try {
    const parsed = JSON.parse(readFileSync(path.join(lpmDir, WORKTREE_FILE), 'utf8')) as Partial<CopyRecord>;
    if (typeof parsed.source_project !== 'string' || typeof parsed.files !== 'object' || parsed.files === null) {
      return null;
    }
    return {
      source_project: parsed.source_project,
      copied_at: typeof parsed.copied_at === 'string' ? parsed.copied_at : '',
      ...(typeof parsed.merged_at === 'string' ? { merged_at: parsed.merged_at } : {}),
      ids: Array.isArray(parsed.ids) ? parsed.ids.filter((id): id is string => typeof id === 'string') : [],
      files: Object.fromEntries(
        Object.entries(parsed.files).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
      ),
    };
  } catch {
    return null;
  }
}

/** Write the copy record of the board folder `lpmDir`. */
export function writeCopyRecord(lpmDir: string, record: CopyRecord): void {
  const sorted: CopyRecord = {
    ...record,
    ids: [...record.ids].sort(),
    files: Object.fromEntries(Object.entries(record.files).sort(([a], [b]) => a.localeCompare(b))),
  };
  writeFileAtomic(path.join(lpmDir, WORKTREE_FILE), `${JSON.stringify(sorted, null, 2)}\n`);
}

/**
 * How a copy and a merge treat one file of a board folder.
 *
 * - `machine`: never copied and never merged. The board's own git repository,
 *   the write lock, `project.json`, `worktree.json` and the temporary files of
 *   an atomic write belong to one folder on one computer.
 * - `checkout`: `local.json` and the credentials. A copy writes them only into
 *   a board folder that has none. A merge never changes them.
 * - `derived`: `INDEX.md` and `state.json`. A copy writes them as they are. A
 *   merge renders `INDEX.md` again and takes the larger value of each counter.
 * - `document`: every other file. A copy writes it, and a merge compares it.
 */
export type FileRole = 'machine' | 'checkout' | 'derived' | 'document';

/** The role of the file `relative` (forward slashes, relative to the board folder). */
export function fileRole(relative: string): FileRole {
  const parts = relative.split('/');
  const top = parts[0]!;
  const name = parts[parts.length - 1]!;
  if (top === '.git' || /\.tmp\.\d+\.[0-9a-f]+$/.test(name)) return 'machine';
  if (parts.length === 1 && (isLockFileName(top) || top === PROJECT_FILE || top === WORKTREE_FILE)) return 'machine';
  if (parts.length === 1 && (top === LOCAL_FILE || top === CREDENTIALS_FILE)) return 'checkout';
  if (parts.length === 3 && top === 'remotes' && name.startsWith('credentials')) return 'checkout';
  if (parts.length === 1 && (top === INDEX_FILE || top === STATE_FILE)) return 'derived';
  return 'document';
}

/** The SHA-256 digest of `bytes`, in hex. */
export function digestOf(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/**
 * Every file below the board folder `lpmDir` except the `machine` files, keyed
 * by the path relative to `lpmDir` with forward slashes. A missing folder
 * gives an empty map.
 */
export function readBoardFiles(lpmDir: string): Map<string, Buffer> {
  const files = new Map<string, Buffer>();
  const walk = (dir: string, prefix: string): void => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (fileRole(relative) === 'machine') continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full, relative);
      else if (entry.isFile()) files.set(relative, readFileSync(full));
    }
  };
  walk(lpmDir, '');
  return files;
}

/** The digest of each `document` file of `files`: the content of a copy record. */
export function documentDigests(files: ReadonlyMap<string, Uint8Array>): Record<string, string> {
  const digests: Record<string, string> = {};
  for (const [relative, bytes] of files) {
    if (fileRole(relative) === 'document') digests[relative] = digestOf(bytes);
  }
  return digests;
}
