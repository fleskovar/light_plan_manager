import { readFileSync, writeFileSync } from 'node:fs';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { BoardPaths } from '../src/core/index.js';
import {
  applyFixes,
  attemptCompletion,
  blockersOf,
  boardActions,
  checkBoard,
  createIssue,
  findIssue,
  findResource,
  isDue,
  linkIssue,
  listComments,
  moveNode,
  nextTasks,
  readConditionFile,
  saveAction,
  setCurrentUser,
  simulateQueue,
  startWork,
  verifyClosed,
} from '../src/core/index.js';
import { toSnapshot } from '../src/sync/index.js';
import { cleanupBoards, reload } from './helpers.js';
import { addCondition, conditionsPath, exits, issueOf, seedProject, statusOf } from './support/conditions.js';

afterAll(cleanupBoards);

let paths: BoardPaths;
beforeEach(() => {
  paths = seedProject();
});

function move(id: string, status: string): void {
  const { board, issue } = issueOf(paths, id);
  moveNode(board, issue, { status });
}

/** A hand edit of the status in the markdown file. */
function edit(id: string, status: string): void {
  const { issue } = issueOf(paths, id);
  writeFileSync(issue.file, readFileSync(issue.file, 'utf8').replace(/^status: .*$/m, `status: ${status}`));
}

const verify = (revert: boolean, ids: string[] | null = null) => verifyClosed(reload(paths), ids, { revert });
const messages = (): string[] => checkBoard(reload(paths)).map((problem) => problem.message);
const hasRecord = (id: string): boolean => reload(paths).conditions.get(id)?.hasRecord === true;

describe('an unverified issue', () => {
  beforeEach(() => {
    const board = reload(paths);
    linkIssue(board, findIssue(board, 'LP-5')!, { dependsOn: ['LP-4'] });
  });

  it('blocks its dependents and keeps its parent open until the conditions pass', async () => {
    addCondition(paths, 'LP-4', { id: 'a', kind: 'command', run: exits(0) });
    move('LP-4', 'done');
    let board = reload(paths);
    expect(blockersOf(board, findIssue(board, 'LP-5')!).map((issue) => issue.id)).toEqual(['LP-4']);
    expect(nextTasks(board, 'RS-1').map((task) => task.issue.id)).not.toContain('LP-5');
    expect(toSnapshot(board).issues.find((issue) => issue.id === 'LP-4')!.conditions).toEqual({ count: 1, verified: false });
    move('LP-5', 'done');
    expect(statusOf(paths, 'LP-3')).toBe('in_progress');

    expect((await verify(true)).map((result) => result.outcome)).toEqual(['verified']);
    board = reload(paths);
    expect(toSnapshot(board).issues.find((issue) => issue.id === 'LP-4')!.conditions).toEqual({ count: 1, verified: true });
    // The feature waits for its review now, as it does on a board without conditions.
    expect(statusOf(paths, 'LP-3')).toBe('to_review');
  });

  it('does not fire an action that waits for its end state', async () => {
    addCondition(paths, 'LP-4', { id: 'a', kind: 'command', run: exits(0) });
    saveAction(reload(paths), 'LP-5', { id: 'go', when: { source: 'upstream', status: ['done'] }, prompt: 'Go.' }, { as: 'create', approve: true });
    const due = () => boardActions(reload(paths)).flatMap((entry) => entry.actions).filter(isDue).length;
    move('LP-4', 'done');
    expect(due()).toBe(0);
    await verify(true);
    expect(due()).toBe(1);
  });

  it('goes back with a comment when a condition fails', async () => {
    addCondition(paths, 'LP-4', { id: 'a', kind: 'command', run: exits(3) });
    edit('LP-4', 'done');
    expect(messages().join('\n')).toMatch(/is "done" but its conditions did not pass/);
    const [result] = await verify(true);
    expect(result).toMatchObject({ issue: 'LP-4', outcome: 'reverted', status: 'backlog' });
    expect(statusOf(paths, 'LP-4')).toBe('backlog');
    expect(listComments(reload(paths), 'LP-4')[0]!.body).toMatch(/FAILED `a`: exit code 3/);
  });

  it('goes back to the work status when somebody started it', async () => {
    addCondition(paths, 'LP-4', { id: 'a', kind: 'command', run: exits(1) });
    const { board, issue } = issueOf(paths, 'LP-4');
    await startWork(board, issue, { assignee: 'RS-1' });
    move('LP-4', 'done');
    expect((await verify(true))[0]!.status).toBe('in_progress');
  });

  it('stays closed and unverified without `revert`, or when a command waits for approval', async () => {
    addCondition(paths, 'LP-4', { id: 'a', kind: 'command', run: exits(1) });
    addCondition(paths, 'LP-5', { id: 'a', kind: 'command', run: exits(9) }, false);
    move('LP-4', 'done');
    move('LP-5', 'done');
    expect((await verify(false, ['LP-4']))[0]!.outcome).toBe('unverified');
    expect(statusOf(paths, 'LP-4')).toBe('done');
    expect((await verify(true, ['LP-5']))[0]).toMatchObject({ outcome: 'unverified', status: 'done' });
    expect(statusOf(paths, 'LP-5')).toBe('done');
    expect(listComments(reload(paths), 'LP-5')).toEqual([]);
  });

  it('is only the first end state: a cancelled issue needs no conditions', async () => {
    addCondition(paths, 'LP-4', { id: 'a', kind: 'command', run: exits(1) });
    const config = readFileSync(paths.configPath, 'utf8');
    writeFileSync(
      paths.configPath,
      config.replace(/^(  - id: done\n(?:    .*\n)*)/m, '$1  - id: cancelled\n    label: Cancelled\n    terminal: true\n'),
    );
    move('LP-4', 'cancelled');
    expect(await verify(true)).toEqual([]);
    expect(blockersOf(reload(paths), issueOf(paths, 'LP-5').issue)).toEqual([]);
  });

  it('is only an issue with conditions', async () => {
    move('LP-4', 'done');
    expect(await verify(true)).toEqual([]);
  });
});

describe('the record', () => {
  beforeEach(async () => {
    addCondition(paths, 'LP-4', { id: 'a', kind: 'command', run: exits(0) });
    const { board, issue } = issueOf(paths, 'LP-4');
    await attemptCompletion(board, issue);
  });

  it('goes away with the end state', () => {
    expect(hasRecord('LP-4')).toBe(true);
    move('LP-4', 'in_progress');
    expect(hasRecord('LP-4')).toBe(false);
    move('LP-4', 'done');
    expect(messages().join('\n')).toMatch(/conditions did not pass/);
  });

  it('is deleted by `lpm check --fix` when a hand edit reopened the issue', () => {
    edit('LP-4', 'in_progress');
    expect(messages().join('\n')).toMatch(/delete the record/);
    expect(applyFixes(reload(paths)).join('\n')).toMatch(/record deleted/);
    expect(hasRecord('LP-4')).toBe(false);
  });

  it('is accepted when a person wrote it by hand', () => {
    addCondition(paths, 'LP-5', { id: 'a', kind: 'command', run: exits(1) });
    const file = conditionsPath(paths, 'LP-5');
    const text = readFileSync(file, 'utf8');
    writeFileSync(file, text.replace(/\n---\n?$/, '\nrecord:\n  result: passed\n---\n'));
    edit('LP-5', 'done');
    expect(readConditionFile(issueOf(paths, 'LP-5').issue.dir)!.error).toBeNull();
    expect(messages().join('\n')).not.toMatch(/conditions did not pass/);
  });
});

describe('a parent with conditions', () => {
  /** `program` has no `rollup: review`, so only its conditions make LP-1 wait. */
  it('waits when everything inside it is finished, although its type has no review', async () => {
    addCondition(paths, 'LP-1', { id: 'a', kind: 'command', run: exits(0) });
    for (const id of ['LP-4', 'LP-5', 'LP-3', 'LP-2']) move(id, 'done');
    expect(statusOf(paths, 'LP-1')).toBe('to_review');
    const board = reload(paths);
    const task = nextTasks(board, 'RS-1').find((entry) => entry.issue.id === 'LP-1');
    expect(task?.stage).toBe('review');

    expect((await attemptCompletion(board, findIssue(board, 'LP-1')!)).complete).toBe(true);
    expect(statusOf(paths, 'LP-1')).toBe('done');
  });

  it('closes by the roll-up without conditions, as before', () => {
    for (const id of ['LP-4', 'LP-5', 'LP-3', 'LP-2']) move(id, 'done');
    expect(statusOf(paths, 'LP-1')).toBe('done');
  });

  it('cannot close over open work, and goes back when somebody does it by hand', async () => {
    addCondition(paths, 'LP-3', { id: 'a', kind: 'command', run: exits(0) });
    const { board, issue } = issueOf(paths, 'LP-3');
    await expect(attemptCompletion(board, issue)).rejects.toThrow();
    move('LP-4', 'done');
    edit('LP-3', 'done');
    const [result] = await verify(true, ['LP-3']);
    expect(result).toMatchObject({ outcome: 'reverted', status: 'in_progress' });
    expect(result!.report.conditions[0]!.reason).toMatch(/still open: LP-5/);
  });

  it('is an atomic story: its last sub-task does not close it', async () => {
    createIssue(reload(paths), { type: 'sub_task', title: 'Form', parentId: 'LP-4' });
    addCondition(paths, 'LP-4', { id: 'a', kind: 'command', run: exits(0) });
    move('LP-6', 'done');
    // It keeps its status, so the queue still offers it to the person who closes it.
    expect(statusOf(paths, 'LP-4')).toBe('backlog');
    const { board, issue } = issueOf(paths, 'LP-4');
    expect((await attemptCompletion(board, issue)).complete).toBe(true);
  });
});

describe('the prediction and the check', () => {
  it('assumes in a simulation that the conditions pass', () => {
    const order = () => simulateQueue(reload(paths), findResource(reload(paths), 'RS-1')!).steps.map((step) => step.issue.id);
    const before = order();
    expect(before).toContain('LP-3');
    addCondition(paths, 'LP-4', { id: 'a', kind: 'command', run: exits(0) });
    addCondition(paths, 'LP-3', { id: 'a', kind: 'command', run: exits(0) });
    expect(order()).toEqual(before);
  });

  it('warns about a condition with a mistake, and about a parent that cannot wait', () => {
    addCondition(paths, 'LP-4', { id: 'a', kind: 'command', run: 'x' });
    const file = conditionsPath(paths, 'LP-4');
    writeFileSync(file, readFileSync(file, 'utf8').replace('kind: command', 'kind: comand'));
    expect(messages().join('\n')).toMatch(/condition "a": "kind" must be one of/);

    paths = seedProject({ gates: false });
    addCondition(paths, 'LP-4', { id: 'a', kind: 'command', run: 'x' });
    createIssue(reload(paths), { type: 'feature', title: 'Two', parentId: 'LP-2' });
    addCondition(paths, 'LP-6', { id: 'a', kind: 'command', run: 'x' });
    createIssue(reload(paths), { type: 'user_story', title: 'Three', parentId: 'LP-6' });
    expect(messages().join('\n')).toMatch(/LP-6: has conditions and issues inside it/);
    setCurrentUser(reload(paths), 'RS-1');
  });
});
