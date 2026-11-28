import { existsSync, mkdirSync, readdirSync, rmSync, rmdirSync } from 'node:fs';
import path from 'node:path';
import { loadBoard, type LoadedBoard } from '../board/load.js';
import { BoardError } from '../errors.js';
import type { NodeKind } from '../model/types.js';
import { writeFileAtomic } from '../storage/atomic.js';
import { samePath } from '../storage/central.js';
import { gitMainWorktree, gitTopLevel, isGitRepo, isIgnoredByGit, isTrackedByGit } from '../storage/git.js';
import { ensureLocalIgnored } from '../storage/local.js';
import { withBoardLock } from '../storage/lock.js';
import type { BoardPaths } from '../storage/paths.js';
import {
  CONFIG_FILE,
  LPM_DIR,
  boardPathsAt,
  findBoardPaths,
  nodeDirName,
  readProjectLink,
  readStorePointer,
  resolveBoardDir,
} from '../storage/paths.js';
import { readState, writeState, counterFor, type BoardState } from '../storage/state.js';
import {
  type CopyRecord,
  digestOf,
  documentDigests,
  fileRole,
  readBoardFiles,
  readCopyRecord,
  writeCopyRecord,
  writeProjectLink,
} from '../storage/worktree.js';
import { writeBoardIndex } from './board-index.js';
import { withBoardWrite } from './git-sync.js';

/**
 * Boards and git worktrees: the operations behind `lpm worktree`.
 *
 * A git worktree is a second checkout of the same repository. A board that the
 * repository does not track (`.lpm/` in `.gitignore`) is not in a new
 * worktree. These operations give the worktree a board in one of two ways:
 *
 * - `linkCheckout` writes a worktree link: `<checkout>/.lpm/config.yml` with
 *   the key `linked_project`. Every command in the checkout then works on the
 *   board of the linked project (`resolveBoardDir` in `storage/paths.ts`).
 * - `copyBoard` copies the board files into `<checkout>/.lpm` and writes the
 *   copy record `worktree.json`, which holds the digest of each file.
 *
 * `mergeBoards` brings the changes of a copy back into its source project. It
 * compares each file of the two boards with the copy record, as git compares
 * two branches with their merge base. A file that one side changed takes that
 * side's version. A file that both sides changed differently is a conflict.
 * An id that both boards created after the copy is renumbered in the copy
 * first, so that the merged board never holds two documents with one id.
 * @see docs/worktrees.md
 */

/** What a checkout folder holds in `.lpm/config.yml`. */
export type CheckoutBoard =
  | { kind: 'none' }
  /** A worktree link to the board of `project`. */
  | { kind: 'link'; project: string }
  /** A board of its own: local in `<checkout>/.lpm`, or central through a store pointer. */
  | { kind: 'board'; paths: BoardPaths; central: boolean };

/**
 * The checkout folder of `dir`: the top folder of its git work tree, or `dir`
 * itself outside git. A `.lpm` folder stands for the folder that holds it.
 */
export function checkoutFolder(dir: string): string {
  const resolved = path.resolve(dir);
  const folder = path.basename(resolved) === LPM_DIR ? path.dirname(resolved) : resolved;
  const top = gitTopLevel(folder);
  // A board can have its own repository in `.lpm`. Its checkout is the folder above.
  if (top !== null && path.basename(top) === LPM_DIR) return checkoutFolder(path.dirname(top));
  return top ?? folder;
}

/** The main checkout of the git repository that `dir` sits in, or null outside git. */
export function mainCheckoutOf(dir: string): string | null {
  return gitMainWorktree(dir);
}

/** What `<checkout>/.lpm/config.yml` holds. A parent folder is not searched. */
export function boardOfCheckout(checkout: string): CheckoutBoard {
  const lpmDir = path.join(checkout, LPM_DIR);
  const file = path.join(lpmDir, CONFIG_FILE);
  if (!existsSync(file)) return { kind: 'none' };
  const project = readProjectLink(file);
  if (project !== null) return { kind: 'link', project };
  return { kind: 'board', paths: resolveBoardDir(lpmDir, checkout), central: readStorePointer(file) !== null };
}

/** The board of a project folder, following a link or a pointer. Throws when the folder has no board. */
function requireBoardOf(project: string, role: string): BoardPaths {
  const lpmDir = path.join(project, LPM_DIR);
  if (!existsSync(path.join(lpmDir, CONFIG_FILE))) {
    throw new BoardError(`The ${role} ${project} has no board`, [
      `There is no ${path.join(LPM_DIR, CONFIG_FILE)} in ${project}.`,
    ]);
  }
  return resolveBoardDir(lpmDir, project);
}

export interface WorktreeStatus {
  /** The checkout folder that the status is about. */
  checkout: string;
  /** The main checkout of the git repository, or null outside git. */
  main: string | null;
  /** True when `checkout` is the main checkout, or is not in git. */
  isMain: boolean;
  /** What `<checkout>/.lpm/config.yml` holds. */
  board: CheckoutBoard;
  /** The board that a link leads to, when `board` is a link and the link works. */
  linked: BoardPaths | null;
  /** The error of a link that does not work. */
  linkError: string | null;
  /**
   * The board of a parent folder, when the checkout has no `.lpm` folder and
   * sits inside another project. Commands in the checkout find that board.
   */
  inherited: BoardPaths | null;
  /** The copy record of the board, when `board` is a copy. */
  record: CopyRecord | null;
  /** The document files that changed since the copy or the last merge. Empty without a record. */
  unmerged: string[];
}

/** How the checkout that holds `dir` reaches its board. */
export function worktreeStatus(dir: string): WorktreeStatus {
  const checkout = checkoutFolder(dir);
  const main = mainCheckoutOf(checkout);
  const board = boardOfCheckout(checkout);
  let linked: BoardPaths | null = null;
  let linkError: string | null = null;
  if (board.kind === 'link') {
    try {
      linked = resolveBoardDir(path.join(checkout, LPM_DIR), checkout);
    } catch (error) {
      linkError = error instanceof Error ? error.message : String(error);
    }
  }
  const record = board.kind === 'board' ? readCopyRecord(board.paths.lpmDir) : null;
  let inherited: BoardPaths | null = null;
  if (board.kind === 'none') {
    try {
      inherited = findBoardPaths(checkout);
    } catch {
      // A broken board above the checkout is not this checkout's board.
    }
  }
  return {
    checkout,
    main,
    isMain: main === null || samePath(main, checkout),
    board,
    linked,
    linkError,
    inherited,
    record,
    unmerged: board.kind === 'board' && record ? unmergedFiles(board.paths, record) : [],
  };
}

/** The document files of the board that differ from the copy record. */
function unmergedFiles(paths: BoardPaths, record: CopyRecord): string[] {
  const now = documentDigests(readBoardFiles(paths.lpmDir));
  const names = new Set([...Object.keys(now), ...Object.keys(record.files)]);
  return [...names].filter((name) => now[name] !== record.files[name]).sort();
}

/**
 * The project that a command names with `--to`, `--from` or `--into`, or the
 * main checkout when it names none. Throws when there is neither.
 */
function projectOrMain(dir: string | undefined, checkout: string, flag: string): string {
  if (dir !== undefined) return checkoutFolder(dir);
  const main = mainCheckoutOf(checkout);
  if (main === null) {
    throw new BoardError(`${checkout} is not in a git repository, so it has no main checkout`, [
      `Name the project folder with ${flag} <dir>.`,
    ]);
  }
  return main;
}

/** Refuse to remove or replace a board that holds changes that no merge brought back. */
function requireMerged(paths: BoardPaths, consequence: string): void {
  const record = readCopyRecord(paths.lpmDir);
  if (!record) return;
  const changed = unmergedFiles(paths, record);
  if (!changed.length) return;
  throw new BoardError(`The board in ${paths.lpmDir} has ${changed.length} changed files that no merge brought back`, [
    `${consequence} would lose them: ${changed.slice(0, 5).join(', ')}${changed.length > 5 ? ', ...' : ''}.`,
    `Run \`lpm worktree merge\` first. It brings the changes back into ${record.source_project}.`,
  ]);
}

/** Refuse a board that the code repository tracks: each branch then carries its own board, and git merges it. */
function requireUntracked(checkout: string): void {
  const file = path.join(checkout, LPM_DIR, CONFIG_FILE);
  if (existsSync(file) && isTrackedByGit(file)) {
    throw new BoardError(`git tracks ${path.join(LPM_DIR, CONFIG_FILE)} in ${checkout}`, [
      'This repository commits its board, so each branch and each worktree has its own copy of it.',
      'git merges the board with the code. A link or a copy would change files that git tracks.',
    ]);
  }
}

/** Delete every entry of a local board folder. */
function removeLocalBoard(lpmDir: string): void {
  for (const name of readdirSync(lpmDir)) rmSync(path.join(lpmDir, name), { recursive: true, force: true });
}

/** A warning when git does not ignore the file `.lpm/config.yml` of the checkout, or null. */
function ignoreWarning(checkout: string): string | null {
  if (!isGitRepo(checkout)) return null;
  if (isIgnoredByGit(checkout, `${LPM_DIR}/${CONFIG_FILE}`)) return null;
  return `git does not ignore ${LPM_DIR}/ in ${checkout}. Add the line ".lpm/" to .gitignore, so that the board files of this checkout are not committed.`;
}

export interface WorktreeLinkOptions {
  /** Replace a board of the checkout. Refused when the board holds changes that no merge brought back. */
  replace?: boolean;
}

export interface WorktreeLinkResult {
  /** The link file that was written: `<checkout>/.lpm/config.yml`. */
  file: string;
  /** The project folder that the link names. */
  project: string;
  /** The board that the checkout now uses. */
  paths: BoardPaths;
  warnings: string[];
}

/**
 * Make the checkout `checkout` use the board of `project`: write the key
 * `linked_project` to `<checkout>/.lpm/config.yml`. Without `project`, the
 * link names the main checkout of the git repository. A project that is
 * itself linked is followed, so that the link names the project with the board.
 */
export function linkCheckout(checkout: string, project?: string, options: WorktreeLinkOptions = {}): WorktreeLinkResult {
  const from = checkoutFolder(checkout);
  const named = projectOrMain(project, from, '--to');
  const target = requireBoardOf(named, 'project');
  const linkTo = target.root;
  if (samePath(linkTo, from)) {
    throw new BoardError(`${from} cannot link to its own board`, [
      'Run `lpm worktree link` in a worktree, or name another project folder with --to <dir>.',
    ]);
  }
  requireUntracked(from);

  const current = boardOfCheckout(from);
  if (current.kind === 'board') {
    if (!options.replace) {
      throw new BoardError(`${from} has a board of its own`, [
        `The board is in ${current.paths.lpmDir}.`,
        '`lpm worktree merge` brings its changes back into the main checkout.',
        'Then `lpm worktree link --replace` deletes this board and writes the link.',
      ]);
    }
    if (!current.central) requireMerged(current.paths, 'Replacing the board');
  }

  const lpmDir = path.join(from, LPM_DIR);
  const file = withBoardLock(boardPathsAt(lpmDir, { root: from }), 'link the worktree', () => {
    if (current.kind === 'board' && !current.central) removeLocalBoard(lpmDir);
    return writeProjectLink(from, linkTo);
  });
  const warnings: string[] = [];
  const ignored = ignoreWarning(from);
  if (ignored) warnings.push(ignored);
  return { file, project: linkTo, paths: resolveBoardDir(lpmDir, from), warnings };
}

/** Remove the worktree link of `checkout`. Returns the file that was removed. Throws when there is no link. */
export function unlinkCheckout(checkout: string): string {
  const from = checkoutFolder(checkout);
  const current = boardOfCheckout(from);
  if (current.kind !== 'link') {
    throw new BoardError(`${from} has no worktree link`, [
      current.kind === 'board' ? `It has a board of its own, in ${current.paths.lpmDir}.` : `There is no ${LPM_DIR} folder.`,
    ]);
  }
  const lpmDir = path.join(from, LPM_DIR);
  const file = path.join(lpmDir, CONFIG_FILE);
  rmSync(file, { force: true });
  // The link was the only file of the folder that `lpm worktree link` made.
  try {
    if (readdirSync(lpmDir).length === 0) rmdirSync(lpmDir);
  } catch {
    // Another file is in the folder, or the folder is gone. Both are fine.
  }
  return file;
}

// ---------------------------------------------------------------------------
// Copy

export interface BoardCopyOptions {
  /** Overwrite a board of the target. Refused when the board holds changes that no merge brought back. */
  replace?: boolean;
  now?: Date;
}

export interface BoardCopyResult {
  /** The board that was copied. */
  from: BoardPaths;
  /** The board that the copy wrote. */
  to: BoardPaths;
  /** The number of files that were written. */
  files: number;
  record: CopyRecord;
  warnings: string[];
}

/** Write each file of `writes` below `lpmDir`, delete each path that maps to null, and remove the folders that became empty. */
function applyFiles(lpmDir: string, writes: ReadonlyMap<string, Uint8Array | null>): void {
  const emptied = new Set<string>();
  for (const [relative, bytes] of writes) {
    const file = path.join(lpmDir, ...relative.split('/'));
    if (bytes === null) {
      rmSync(file, { force: true });
      emptied.add(path.dirname(file));
    } else {
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileAtomic(file, bytes);
    }
  }
  const root = path.resolve(lpmDir);
  const dirs = [...emptied].sort((a, b) => b.length - a.length);
  for (let dir of dirs) {
    while (path.resolve(dir) !== root && dir.startsWith(root)) {
      try {
        if (readdirSync(dir).length) break;
        rmdirSync(dir);
      } catch {
        break;
      }
      dir = path.dirname(dir);
    }
  }
}

/** The id of every document of a loaded board. */
function idsOf(board: LoadedBoard): string[] {
  return documentsOf(board).map((doc) => doc.id);
}

/**
 * Copy the board of the project `from` into the checkout `to`, and write the
 * copy record. Without `from`, the board of the main checkout is copied. The
 * target is `<to>/.lpm`, or the board that a store pointer in it names. A
 * worktree link in the target is replaced. A board in the target is replaced
 * only with `replace`.
 */
export function copyBoard(to: string, from?: string, options: BoardCopyOptions = {}): BoardCopyResult {
  const target = checkoutFolder(to);
  const sourceProject = projectOrMain(from, target, '--from');
  const source = requireBoardOf(sourceProject, 'source');
  requireUntracked(target);

  const current = boardOfCheckout(target);
  const targetPaths =
    current.kind === 'board' ? current.paths : boardPathsAt(path.join(target, LPM_DIR), { root: target });
  if (samePath(source.lpmDir, targetPaths.lpmDir)) {
    throw new BoardError(`${target} already uses the board in ${source.lpmDir}`, [
      'Name another target folder, or another source with --from <dir>.',
    ]);
  }
  if (current.kind === 'board') {
    if (!options.replace) {
      throw new BoardError(`${target} has a board already, in ${targetPaths.lpmDir}`, [
        'Use `lpm worktree merge` to bring two boards together.',
        'Or run the copy with --replace, which overwrites every document of that board.',
      ]);
    }
    requireMerged(targetPaths, 'The copy');
  }

  let files = new Map<string, Buffer>();
  const record = withBoardLock(source, 'copy the board', () =>
    withBoardWrite(
      targetPaths,
      'copy the board',
      () => {
        files = readBoardFiles(source.lpmDir);
        const existing = readBoardFiles(targetPaths.lpmDir);
        if (current.kind === 'link') existing.delete(CONFIG_FILE);
        const writes = new Map<string, Uint8Array | null>();
        for (const [relative, bytes] of files) {
          if (fileRole(relative) === 'checkout' && existing.has(relative)) continue;
          writes.set(relative, bytes);
        }
        for (const relative of existing.keys()) {
          if (!files.has(relative) && fileRole(relative) !== 'checkout') writes.set(relative, null);
        }
        applyFiles(targetPaths.lpmDir, writes);
        const record: CopyRecord = {
          source_project: path.resolve(source.root),
          copied_at: (options.now ?? new Date()).toISOString(),
          ids: idsOf(loadBoard(targetPaths)),
          files: {},
        };
        // The record exists before `ensureLocalIgnored` runs, so that the
        // board's .gitignore lists it. The digests are taken after that edit.
        writeCopyRecord(targetPaths.lpmDir, record);
        ensureLocalIgnored(targetPaths);
        record.files = documentDigests(readBoardFiles(targetPaths.lpmDir));
        writeCopyRecord(targetPaths.lpmDir, record);
        return record;
      },
      // A new folder has no config yet, and so no git sync. A replaced board keeps its own.
      current.kind === 'board' ? undefined : null,
    ),
  );

  const warnings: string[] = [];
  const ignored = current.kind === 'board' && current.central ? null : ignoreWarning(target);
  if (ignored) warnings.push(ignored);
  return { from: source, to: targetPaths, files: files.size, record, warnings };
}

// ---------------------------------------------------------------------------
// Merge

/** Which side's version a merge keeps for a file that both boards changed. */
export type MergePreference = 'from' | 'into';

/**
 * A file that both boards changed differently since the copy record.
 *
 * - `both-changed`: both boards hold the file, with different content.
 * - `both-added`: neither the record nor the other board had it before. Only
 *   without a copy record.
 * - `deleted-in-from`: the copy deleted the file, and the target changed it.
 * - `deleted-in-into`: the target deleted the file, and the copy changed it.
 */
export interface MergeConflict {
  path: string;
  reason: 'both-changed' | 'both-added' | 'deleted-in-from' | 'deleted-in-into';
}

/** A document of the copy that got a new id because the target created the same id. */
export interface MergeRename {
  kind: NodeKind;
  from: string;
  to: string;
}

/** The result of `planMerge`: what a merge writes into the target. */
export interface MergePlan {
  /** Path -> the new content, or null to delete the file. Only `document` files. */
  writes: Map<string, Uint8Array | null>;
  conflicts: MergeConflict[];
  /** The paths of `writes` that the copy added, changed and deleted. */
  added: string[];
  changed: string[];
  deleted: string[];
}

/**
 * The three-way merge of the `document` files of two boards.
 *
 * `base` holds the digest of each file at the time of the copy (the copy
 * record), or is null when there is no record. For each path:
 *
 * - Both boards hold the same content, or both lack the file: no change.
 * - The copy holds the base version: the target keeps its version.
 * - The target holds the base version: the copy's version goes in.
 * - Otherwise: a conflict. `prefer` settles it, and without `prefer` the
 *   path is listed in `conflicts` and is not written.
 *
 * Without a record, a file that only the copy holds goes in, a file that only
 * the target holds stays, and a file with different content is a conflict.
 */
export function planMerge(
  base: Readonly<Record<string, string>> | null,
  from: ReadonlyMap<string, Uint8Array>,
  into: ReadonlyMap<string, Uint8Array>,
  prefer?: MergePreference,
): MergePlan {
  const plan: MergePlan = { writes: new Map(), conflicts: [], added: [], changed: [], deleted: [] };
  const names = new Set([...from.keys(), ...into.keys(), ...Object.keys(base ?? {})]);
  for (const name of [...names].sort()) {
    if (fileRole(name) !== 'document') continue;
    const ours = from.get(name);
    const theirs = into.get(name);
    const ourDigest = ours === undefined ? undefined : digestOf(ours);
    const theirDigest = theirs === undefined ? undefined : digestOf(theirs);
    if (ourDigest === theirDigest) continue;

    const take = (): void => {
      plan.writes.set(name, ours ?? null);
      if (ours === undefined) plan.deleted.push(name);
      else if (theirs === undefined) plan.added.push(name);
      else plan.changed.push(name);
    };

    let conflict: MergeConflict['reason'] | null = null;
    if (base === null) {
      if (ours === undefined) continue;
      if (theirs === undefined) {
        take();
        continue;
      }
      conflict = 'both-added';
    } else {
      const was = base[name];
      if (ourDigest === was) continue;
      if (theirDigest === was) {
        take();
        continue;
      }
      conflict = ours === undefined ? 'deleted-in-from' : theirs === undefined ? 'deleted-in-into' : 'both-changed';
    }
    if (prefer === 'from') take();
    else if (prefer !== 'into') plan.conflicts.push({ path: name, reason: conflict });
  }
  return plan;
}

/** One document of a loaded board, with its folder relative to the board folder. */
interface DocumentRef {
  kind: NodeKind;
  id: string;
  /** The folder of the document, relative to the board folder, with forward slashes. */
  dir: string;
}

function documentsOf(board: LoadedBoard): DocumentRef[] {
  const all = [...board.issues, ...board.periods, ...board.resources, ...board.squads, ...board.templates];
  return all
    .filter((node) => !node.id.startsWith('#'))
    .map((node) => ({
      kind: node.kind,
      id: node.id,
      dir: path.relative(board.paths.lpmDir, node.dir).split(path.sep).join('/'),
    }));
}

/** The prefix and the number of an id such as `LP-12`, or null for another shape. */
function splitId(id: string): { prefix: string; number: number } | null {
  const match = /^(.*)-(\d+)$/.exec(id);
  return match ? { prefix: match[1]!, number: Number.parseInt(match[2]!, 10) } : null;
}

const ID_BOUNDARY_BEFORE = '(?<![A-Za-z0-9_-])';
const ID_BOUNDARY_AFTER = '(?![0-9])';
/** The files whose text can name an id. */
const TEXT_FILE = /\.(md|json|ya?ml|txt)$/i;

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * The ids that both boards created after the copy, each with a new id that
 * neither board uses. `baseIds` are the ids of the copy record.
 */
export function collidingIds(
  fromDocs: readonly DocumentRef[],
  intoDocs: readonly DocumentRef[],
  baseIds: ReadonlySet<string>,
  counters: BoardState,
): MergeRename[] {
  const intoIds = new Set(intoDocs.map((doc) => doc.id));
  const taken = new Set([...intoIds, ...fromDocs.map((doc) => doc.id)]);
  const next = new Map<string, number>();
  const renames: MergeRename[] = [];
  for (const doc of fromDocs) {
    if (!intoIds.has(doc.id) || baseIds.has(doc.id)) continue;
    const parts = splitId(doc.id);
    if (!parts) continue;
    const key = `${doc.kind}:${parts.prefix}`;
    let number = next.get(key);
    if (number === undefined) {
      const used = [...taken]
        .map(splitId)
        .filter((id): id is { prefix: string; number: number } => id !== null && id.prefix === parts.prefix)
        .map((id) => id.number);
      number = Math.max(counters[counterFor(doc.kind)], ...used);
    }
    let id: string;
    do {
      number += 1;
      id = `${parts.prefix}-${number}`;
    } while (taken.has(id));
    next.set(key, number);
    taken.add(id);
    renames.push({ kind: doc.kind, from: doc.id, to: id });
  }
  return renames;
}

/**
 * The files of the copy after `renames`: each renamed document folder gets
 * its new name, and each id is replaced in the text of each file that changed
 * since the copy record. A file that did not change cannot name an id that the
 * copy created.
 */
export function renameInFiles(
  files: ReadonlyMap<string, Uint8Array>,
  docs: readonly DocumentRef[],
  renames: readonly MergeRename[],
  base: Readonly<Record<string, string>> | null,
): Map<string, Uint8Array> {
  if (!renames.length) return new Map(files);
  const newId = new Map(renames.map((rename) => [rename.from, rename.to]));
  // Deeper folders first, so that a renamed parent still finds the new name of its child.
  const folders = docs
    .filter((doc) => newId.has(doc.id))
    .sort((a, b) => b.dir.split('/').length - a.dir.split('/').length);

  let result = new Map(files);
  for (const doc of folders) {
    const renamedDir = [...doc.dir.split('/').slice(0, -1), nodeDirName(newId.get(doc.id)!)].join('/');
    const moved = new Map<string, Uint8Array>();
    for (const [name, bytes] of result) {
      moved.set(name.startsWith(`${doc.dir}/`) ? `${renamedDir}${name.slice(doc.dir.length)}` : name, bytes);
    }
    result = moved;
  }

  const pattern = new RegExp(
    `${ID_BOUNDARY_BEFORE}(${[...newId.keys()].map(escapeRegExp).join('|')})${ID_BOUNDARY_AFTER}`,
    'g',
  );
  for (const [name, bytes] of result) {
    if (!TEXT_FILE.test(name) || fileRole(name) !== 'document') continue;
    if (base && base[name] === digestOf(bytes)) continue;
    const text = Buffer.from(bytes).toString('utf8');
    const replaced = text.replace(pattern, (id) => newId.get(id) ?? id);
    if (replaced !== text) result.set(name, Buffer.from(replaced, 'utf8'));
  }
  return result;
}

export interface BoardMergeOptions {
  /** Settle each conflict with the version of this side. Without it, a conflict stops the merge. */
  prefer?: MergePreference;
  /** Compute the merge and write nothing. */
  dryRun?: boolean;
  now?: Date;
}

export interface BoardMergeResult {
  /** The board that was merged: a copy. */
  from: BoardPaths;
  /** The board that the merge wrote. */
  into: BoardPaths;
  /** The documents of the copy that got a new id, in both boards. */
  renames: MergeRename[];
  /** The files that the copy added, changed and deleted in the target. */
  added: string[];
  changed: string[];
  deleted: string[];
  /** The conflicts. With `prefer`, the merge settled them. Without it, the merge wrote nothing. */
  conflicts: MergeConflict[];
  /** True when the merge wrote nothing, because of `dryRun` or of a conflict. */
  dryRun: boolean;
  warnings: string[];
}

function maxState(...states: BoardState[]): BoardState {
  const result = { ...states[0]! };
  for (const state of states.slice(1)) {
    for (const key of Object.keys(result) as Array<keyof BoardState>) result[key] = Math.max(result[key], state[key]);
  }
  return result;
}

/** The counters after `renames`: each counter is at least the number of each new id of its kind. */
function stateAfter(state: BoardState, renames: readonly MergeRename[]): BoardState {
  const result = { ...state };
  for (const rename of renames) {
    const parts = splitId(rename.to);
    if (parts) result[counterFor(rename.kind)] = Math.max(result[counterFor(rename.kind)], parts.number);
  }
  return result;
}

/**
 * The copy record after a merge. A file that holds the same content in both
 * boards gets that digest. Any other file keeps the digest of the old record,
 * so that the next merge still sees the difference.
 */
function recordAfter(
  old: Readonly<Record<string, string>>,
  from: ReadonlyMap<string, Uint8Array>,
  into: ReadonlyMap<string, Uint8Array>,
): Record<string, string> {
  const result: Record<string, string> = {};
  const names = new Set([...Object.keys(old), ...from.keys(), ...into.keys()]);
  for (const name of names) {
    if (fileRole(name) !== 'document') continue;
    const ours = from.get(name);
    const theirs = into.get(name);
    const ourDigest = ours === undefined ? undefined : digestOf(ours);
    const theirDigest = theirs === undefined ? undefined : digestOf(theirs);
    if (ourDigest === theirDigest) {
      if (ourDigest !== undefined) result[name] = ourDigest;
    } else if (old[name] !== undefined) {
      result[name] = old[name]!;
    }
  }
  return result;
}

/**
 * Merge the board of the checkout `from` (a copy) into the board of the
 * project `into`. Without `into`, the target is the project that the copy
 * record names, else the main checkout of the git repository.
 *
 * The merge holds the lock of both boards. It renumbers the colliding ids in
 * the copy first, then writes the merged files, the counters and `INDEX.md`
 * into the target, and then updates the copy record. A conflict without
 * `prefer` stops the merge before any write.
 */
export function mergeBoards(from: string, into?: string, options: BoardMergeOptions = {}): BoardMergeResult {
  const source = checkoutFolder(from);
  const current = boardOfCheckout(source);
  if (current.kind === 'none') throw new BoardError(`${source} has no board to merge`, [`There is no ${LPM_DIR} folder.`]);
  if (current.kind === 'link') {
    throw new BoardError(`${source} has no board to merge: it uses the board of ${current.project}`, [
      'A linked checkout writes every change into that board directly.',
    ]);
  }
  const fromPaths = current.paths;
  const record = readCopyRecord(fromPaths.lpmDir);
  const targetProject =
    into !== undefined ? checkoutFolder(into) : record ? path.resolve(record.source_project) : projectOrMain(undefined, source, '--into');
  const intoPaths = requireBoardOf(targetProject, 'target project');
  if (samePath(fromPaths.lpmDir, intoPaths.lpmDir)) {
    throw new BoardError(`${source} and ${targetProject} use the same board`, [
      'Run `lpm worktree merge` in the worktree, or name the worktree with --from <dir>.',
    ]);
  }

  const warnings: string[] = [];
  if (!record) {
    warnings.push(
      `${fromPaths.lpmDir} has no copy record (worktree.json), so the merge cannot tell which side changed a file. Files with different content are conflicts, and an id that both boards created is not renumbered. Run \`lpm check\` after the merge.`,
    );
  } else if (!samePath(record.source_project, intoPaths.root)) {
    warnings.push(
      `The copy came from ${record.source_project}, not from ${intoPaths.root}. The merge compares both boards with the state of the copy.`,
    );
  }

  const run = (write: boolean): BoardMergeResult => {
    const fromBoard = loadBoard(fromPaths);
    const intoBoard = loadBoard(intoPaths);
    const fromDocs = documentsOf(fromBoard);
    const fromState = readState(fromPaths);
    const intoState = readState(intoPaths);
    const base = record?.files ?? null;
    const renames = record
      ? collidingIds(fromDocs, documentsOf(intoBoard), new Set(record.ids), maxState(fromState, intoState))
      : [];

    const fromFiles = readBoardFiles(fromPaths.lpmDir);
    const renamed = renameInFiles(fromFiles, fromDocs, renames, base);
    const intoFiles = readBoardFiles(intoPaths.lpmDir);
    const plan = planMerge(base, renamed, intoFiles, options.prefer);
    const result: BoardMergeResult = {
      from: fromPaths,
      into: intoPaths,
      renames,
      added: plan.added,
      changed: plan.changed,
      deleted: plan.deleted,
      conflicts: options.prefer ? planMerge(base, renamed, intoFiles).conflicts : plan.conflicts,
      dryRun: !write || (plan.conflicts.length > 0 && !options.prefer),
      warnings,
    };
    if (result.dryRun) return result;

    const merged = stateAfter(maxState(fromState, intoState), renames);
    if (renames.length) {
      // The copy gets the new ids too, so that the next merge does not see them as new again.
      const fromWrites = new Map<string, Uint8Array | null>();
      for (const name of fromFiles.keys()) if (!renamed.has(name)) fromWrites.set(name, null);
      for (const [name, bytes] of renamed) {
        const was = fromFiles.get(name);
        if (was === undefined || digestOf(was) !== digestOf(bytes)) fromWrites.set(name, bytes);
      }
      applyFiles(fromPaths.lpmDir, fromWrites);
      writeBoardIndex(loadBoard(fromPaths));
    }
    writeState(fromPaths, merged);

    withBoardWrite(intoPaths, 'merge a worktree board', () => {
      applyFiles(intoPaths.lpmDir, plan.writes);
      writeState(intoPaths, merged);
      writeBoardIndex(loadBoard(intoPaths));
    });

    const after = readBoardFiles(intoPaths.lpmDir);
    if (record) {
      writeCopyRecord(fromPaths.lpmDir, {
        ...record,
        merged_at: (options.now ?? new Date()).toISOString(),
        ids: [...new Set([...record.ids, ...idsOf(loadBoard(fromPaths)), ...idsOf(loadBoard(intoPaths))])],
        files: recordAfter(record.files, readBoardFiles(fromPaths.lpmDir), after),
      });
    }
    return result;
  };

  const op = 'merge a worktree board';
  return withBoardLock(fromPaths, op, () => withBoardLock(intoPaths, op, () => run(options.dryRun !== true)));
}
