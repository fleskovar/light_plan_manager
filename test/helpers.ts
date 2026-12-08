import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import YAML, { YAMLMap, YAMLSeq } from 'yaml';
import type { BoardPaths, LoadedBoard, PlanningMode } from '../src/core/index.js';
import { ISSUE_FILE, boardPathsAt, ensureLocalIgnored, initBoard, loadBoard } from '../src/core/index.js';

const created: string[] = [];

/**
 * A throwaway board on disk. Registered for cleanup by `cleanupBoards()`.
 *
 * Without the omni periods `lpm init` seeds by default, so a test states its
 * own timeline; pass `{ omni: true }` to get the board a person would.
 *
 * In `periods` mode, although `lpm init` starts a board in `queue` mode: most
 * tests build a timeline to check what a sprint does to the queue, and queue
 * mode ignores every sprint. Pass `{ planning: 'queue' }` for the default board.
 */
export function makeBoard(
  template = 'scrum',
  prefix = 'LP',
  options: { omni?: boolean; planning?: PlanningMode; gates?: boolean } = {},
): BoardPaths {
  const root = mkdtempSync(path.join(os.tmpdir(), 'lpm-test-'));
  created.push(root);
  const paths = initBoard({
    root,
    template,
    prefix,
    git: false,
    omni: options.omni ?? false,
    planning: options.planning ?? 'periods',
    today: '2026-08-10',
  }).paths;
  if (!options.gates) removeGates(paths);
  return paths;
}

/**
 * Remove the review gate that a template ships: every key `rollup`, every
 * waiting status, and the key `review` on the remaining statuses. Works on the
 * text and drops only those lines, so comments and formatting stay as the
 * template wrote them.
 *
 * `makeBoard` calls this unless a test passes `{ gates: true }`. Most tests
 * check something else than the gate and expect a parent to close when its
 * children close. `test/review-gate.test.ts` covers the gate.
 * @see docs/reviews.md
 */
export function removeGates(paths: BoardPaths): void {
  const text = readFileSync(paths.configPath, 'utf8');
  // Each line keeps its own line ending, so the lines that stay are not changed.
  const lines = text.split(/(?<=\n)/);
  const bare = (line: string): string => line.replace(/\r?\n$/, '');
  const isReview = (line: string): boolean => /^\s+review: true\s*(#.*)?$/.test(bare(line));
  const isActive = (line: string): boolean => /^\s+active: true\s*(#.*)?$/.test(bare(line));
  const isRollup = (line: string): boolean => /^\s+rollup: (review|close)\s*(#.*)?$/.test(bare(line));
  const out: string[] = [];
  let inStatuses = false;
  let item: string[] | null = null;
  const flush = (): void => {
    if (!item) return;
    const waiting = item.some(isReview) && !item.some(isActive);
    if (!waiting) out.push(...item);
    item = null;
  };
  for (const line of lines) {
    const plain = bare(line);
    if (/^statuses:/.test(plain)) {
      inStatuses = true;
      out.push(line);
      continue;
    }
    if (inStatuses) {
      if (/^  - /.test(plain)) {
        flush();
        item = [line];
        continue;
      }
      if (item && /^\s{4,}\S/.test(plain)) {
        item.push(line);
        continue;
      }
      flush();
      if (/^\S/.test(plain)) inStatuses = false;
    }
    out.push(line);
  }
  flush();
  const next = out.filter((line) => !isReview(line) && !isRollup(line)).join('');
  if (next !== text) writeFileSync(paths.configPath, next, 'utf8');
}

/** A board whose documents live in a central store, and the project that points at it. */
export interface CentralBoardFixture {
  /** The project folder. Its `.lpm/config.yml` holds only the pointer. */
  project: string;
  /** The central store: the folder that holds `.lpm_central`. */
  store: string;
  /** The central board folder, `<store>/.lpm_central/<name>`. */
  lpmDir: string;
}

/**
 * A central board built by hand, so that the tests of board resolution do not
 * depend on `lpm init --central`.
 *
 * The helper creates a local board, moves its `.lpm` folder to
 * `<store>/.lpm_central/<name>`, and writes the pointer `store: <path>` to
 * `<project>/.lpm/config.yml`. With `projectFile: true` (the default) it also
 * writes `project.json`, which names the project folder.
 */
export function makeCentralBoard(
  options: { name?: string; prefix?: string; projectFile?: boolean } = {},
): CentralBoardFixture {
  const local = makeBoard('scrum', options.prefix ?? 'LP');
  const project = local.root;
  const store = mkdtempSync(path.join(os.tmpdir(), 'lpm-store-'));
  created.push(store);
  const lpmDir = path.join(store, '.lpm_central', options.name ?? path.basename(project));
  mkdirSync(path.dirname(lpmDir), { recursive: true });
  renameSync(local.lpmDir, lpmDir);
  mkdirSync(local.lpmDir);
  writeFileSync(path.join(local.lpmDir, 'config.yml'), `store: ${JSON.stringify(lpmDir)}\n`, 'utf8');
  ensureLocalIgnored(boardPathsAt(lpmDir, { root: project }));
  if (options.projectFile !== false) {
    writeFileSync(
      path.join(lpmDir, 'project.json'),
      `${JSON.stringify({ project_path: project }, null, 2)}\n`,
      'utf8',
    );
  }
  return { project, store, lpmDir };
}

export function cleanupBoards(): void {
  for (const root of created.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
}

export function reload(paths: BoardPaths): LoadedBoard {
  return loadBoard(paths);
}

/**
 * Write a raw document, as a user editing the folder by hand would.
 * Pass PERIOD_FILE as `fileName` to hand-write a period instead of an issue.
 */
export function writeRawIssue(dir: string, content: string, fileName = ISSUE_FILE): string {
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, fileName);
  writeFileSync(file, content, 'utf8');
  return file;
}

export function boardPath(paths: BoardPaths, ...segments: string[]): string {
  return path.join(paths.boardDir, ...segments);
}

/**
 * The arguments an MCP host config passes to `lpm`, with the launcher removed.
 *
 * `lpm mcp setup` and `lpm agent` write `lpm mcp …` when `lpm` is on the PATH
 * and `node <this checkout's CLI> mcp …` when it is not — both correct, and which
 * one a test sees depends on the machine (a developer who ran `npm link` gets
 * the first, a CI runner the second). Asserting on `args` directly made those
 * tests pass on one and fail on the other; `launchCommand`'s own tests cover
 * the choice itself.
 */
export function lpmArgs(entry: { command: string; args: string[] }): string[] {
  return entry.command === 'lpm' ? entry.args : entry.args.slice(1);
}

/**
 * Set the key `rollup` of these issue types in `.lpm/config.yml`.
 *
 * With `review`, the helper also makes sure the board declares the two review
 * statuses: `to_review` (the waiting status) before `in_review`, and
 * `in_review` with `review: true`. A test states its gate this way, so it does
 * not depend on what a template ships. @see docs/reviews.md
 */
export function setRollup(paths: BoardPaths, types: string[], mode: 'close' | 'review'): void {
  const doc = YAML.parseDocument(readFileSync(paths.configPath, 'utf8'));
  for (const type of types) doc.setIn(['issue_types', type, 'rollup'], mode);
  if (mode === 'review') {
    const statuses = doc.get('statuses') as YAMLSeq<YAMLMap>;
    const ids = statuses.items.map((item) => String(item.get('id')));
    const working = ids.indexOf('in_review');
    if (working < 0) throw new Error('setRollup expects a board with an in_review status');
    statuses.items[working]!.set('review', true);
    if (!ids.includes('to_review')) {
      const waiting = doc.createNode({ id: 'to_review', label: 'To review', review: true }) as YAMLMap;
      statuses.items.splice(working, 0, waiting);
    }
  }
  writeFileSync(paths.configPath, doc.toString(), 'utf8');
}
