import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { BoardPaths, Issue, LoadedBoard } from '../../src/core/index.js';
import { conditionsFilePath, createIssue, createResource, findIssue, saveCondition } from '../../src/core/index.js';
import type { ConditionInputDto } from '../../src/shared/index.js';
import { makeBoard, reload } from '../helpers.js';

/** What the tests of the completion conditions share. @see docs/conditions.md */

export function git(cwd: string, ...args: string[]): string {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
  return result.stdout.trim();
}

export function commitAll(cwd: string, message = 'work'): void {
  git(cwd, 'add', '-A');
  git(cwd, '-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-qm', message);
}

/** Write a file of the project, below the folder of the board. */
export function put(paths: BoardPaths, file: string, text: string): void {
  const target = path.join(paths.root, file);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, text);
}

/** Commands in a form that cmd.exe and sh both run. */
export const exits = (code: number): string => `node -e "console.log('output of the check');process.exit(${code})"`;
export const prints = (text: string): string => `node -e "console.log('${text}')"`;
/** Prints the number in the file `count.txt`, and noise on stderr. */
export const COUNT = `node -e "console.error('noise 99');console.log(require('fs').readFileSync('count.txt','utf8').trim())"`;

/**
 * A git project with a scrum board. Resource RS-1 is Ada.
 * program LP-1 > epic LP-2 > feature LP-3 > stories LP-4 and LP-5.
 */
export function seedProject(options: { gates?: boolean } = { gates: true }): BoardPaths {
  const paths = makeBoard('scrum', 'LP', { planning: 'queue', ...options });
  createResource(reload(paths), { type: 'person', title: 'Ada' });
  createIssue(reload(paths), { type: 'program', title: 'Platform', assignee: 'RS-1' });
  createIssue(reload(paths), { type: 'epic', title: 'Checkout', parentId: 'LP-1', assignee: 'RS-1' });
  createIssue(reload(paths), { type: 'feature', title: 'Guest flow', parentId: 'LP-2', assignee: 'RS-1' });
  createIssue(reload(paths), { type: 'user_story', title: 'Guest pays', parentId: 'LP-3', assignee: 'RS-1' });
  createIssue(reload(paths), { type: 'user_story', title: 'Receipt', parentId: 'LP-3', assignee: 'RS-1' });
  put(paths, 'docs/guide.md', 'guide\n');
  put(paths, 'src/a.ts', 'a\n');
  put(paths, 'src/b.ts', 'b\n');
  put(paths, 'count.txt', '141\n');
  git(paths.root, 'init', '-q');
  commitAll(paths.root, 'start');
  return paths;
}

export function issueOf(paths: BoardPaths, id: string): { board: LoadedBoard; issue: Issue } {
  const board = reload(paths);
  return { board, issue: findIssue(board, id)! };
}

export function statusOf(paths: BoardPaths, id: string): string {
  return issueOf(paths, id).issue.status;
}

export function addCondition(paths: BoardPaths, id: string, input: ConditionInputDto, approve = true): void {
  saveCondition(reload(paths), id, input, { as: 'create', approve });
}

export function conditionsPath(paths: BoardPaths, id: string): string {
  return conditionsFilePath(issueOf(paths, id).issue.dir);
}
