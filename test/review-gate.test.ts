import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import type { BoardPaths, LoadedBoard } from '../src/core/index.js';
import {
  BUILTIN_REVIEW_TEMPLATE,
  addComment,
  applyFixes,
  assertReviewClosable,
  blockersOf,
  boardRollups,
  checkBoard,
  claimIssue,
  createIssue,
  createResource,
  findIssue,
  findResource,
  instructionsFor,
  linkIssue,
  linkResource,
  listComments,
  moveIssue,
  nextTasks,
  parseActivity,
  parseConfigText,
  resumableTasks,
  simulateQueue,
} from '../src/core/index.js';
import type { StatusRules } from '../src/shared/index.js';
import { rolledUpStatus } from '../src/shared/index.js';
import { runAgentQueue } from '../src/runner/index.js';
import type { GitDriver, LoopOptions, PiRunner, RunRequest } from '../src/runner/index.js';
import { cleanupBoards, makeBoard, reload, setRollup } from './helpers.js';

afterAll(cleanupBoards);

/**
 * The review gate (docs/reviews.md) on a scrum board where `feature` and `epic`
 * set `rollup: review`.
 *
 * Resources: RS-1 Senior (a person), RS-2 Junior (a person who covers RS-3),
 * RS-3 Jr. developers (a pool).
 *
 * Issues: program LP-1 > epic LP-2 (Senior) > feature LP-3 (Senior) > stories
 * LP-4 and LP-5 (the junior pool). Feature LP-6 (Senior) holds story LP-7
 * (the junior pool), and LP-6 depends on LP-3.
 */
function seed(): BoardPaths {
  const paths = makeBoard('scrum', 'LP', { planning: 'queue' });
  setRollup(paths, ['feature', 'epic'], 'review');
  createResource(reload(paths), { type: 'person', title: 'Senior' });
  createResource(reload(paths), { type: 'person', title: 'Junior' });
  createResource(reload(paths), { type: 'role', title: 'Jr. developers' });
  linkResource(reload(paths), findResource(reload(paths), 'RS-2')!, { covers: ['RS-3'] });

  createIssue(reload(paths), { type: 'program', title: 'Payments' });
  createIssue(reload(paths), { type: 'epic', title: 'Checkout', parentId: 'LP-1', assignee: 'RS-1' });
  createIssue(reload(paths), { type: 'feature', title: 'Guest flow', parentId: 'LP-2', assignee: 'RS-1' });
  createIssue(reload(paths), { type: 'user_story', title: 'Guest checkout', parentId: 'LP-3', assignee: 'RS-3' });
  createIssue(reload(paths), { type: 'user_story', title: 'Guest receipt', parentId: 'LP-3', assignee: 'RS-3' });
  createIssue(reload(paths), { type: 'feature', title: 'Payment capture', parentId: 'LP-2', assignee: 'RS-1' });
  createIssue(reload(paths), { type: 'user_story', title: 'Capture on ship', parentId: 'LP-6', assignee: 'RS-3' });
  linkIssue(reload(paths), findIssue(reload(paths), 'LP-6')!, { dependsOn: ['LP-3'] });
  return paths;
}

function statusOf(board: LoadedBoard, id: string): string {
  return findIssue(board, id)!.status;
}

function setStatus(paths: BoardPaths, id: string, status: string): LoadedBoard {
  const board = reload(paths);
  moveIssue(board, findIssue(board, id)!, { status });
  return reload(paths);
}

/** LP-4 and LP-5 finished, so LP-3 waits for review. */
function storiesDone(): BoardPaths {
  const paths = seed();
  setStatus(paths, 'LP-4', 'done');
  setStatus(paths, 'LP-5', 'done');
  return paths;
}

const ids = (candidates: Array<{ issue: { id: string } }>): string[] =>
  candidates.map((candidate) => candidate.issue.id);

describe('rolledUpStatus with a gate', () => {
  const rules: StatusRules = {
    isTerminal: (status) => status === 'done',
    isActive: (status) => status === 'in_progress' || status === 'in_review',
    isReview: (status) => status === 'to_review' || status === 'in_review',
    terminalStatus: 'done',
    activeStatus: 'in_progress',
    reviewWaitStatus: 'to_review',
    defaultStatus: 'backlog',
  };

  it('moves a gated parent to the waiting status when every child is terminal', () => {
    expect(rolledUpStatus('in_progress', ['done', 'done'], rules, true)).toBe('to_review');
    expect(rolledUpStatus('backlog', ['done'], rules, true)).toBe('to_review');
  });

  it('keeps a review status and a terminal status', () => {
    expect(rolledUpStatus('to_review', ['done', 'done'], rules, true)).toBeNull();
    expect(rolledUpStatus('in_review', ['done', 'done'], rules, true)).toBeNull();
    expect(rolledUpStatus('done', ['done', 'done'], rules, true)).toBeNull();
  });

  it('reopens a parent in review when work inside it is open', () => {
    expect(rolledUpStatus('in_review', ['done', 'backlog'], rules, true)).toBe('in_progress');
    expect(rolledUpStatus('to_review', ['backlog'], rules, true)).toBe('backlog');
  });

  it('applies the rules of today to the other rows', () => {
    expect(rolledUpStatus('done', ['done', 'backlog'], rules, true)).toBe('in_progress');
    expect(rolledUpStatus('backlog', ['in_progress', 'backlog'], rules, true)).toBe('in_progress');
    expect(rolledUpStatus('in_progress', ['backlog'], rules, true)).toBeNull();
  });

  it('closes as before when the parent is not gated', () => {
    expect(rolledUpStatus('in_progress', ['done', 'done'], rules, false)).toBe('done');
    expect(rolledUpStatus('in_review', ['done', 'backlog'], rules, false)).toBeNull();
  });

  it('closes as before when the board declares no waiting status', () => {
    const none: StatusRules = { ...rules, reviewWaitStatus: null };
    expect(rolledUpStatus('in_progress', ['done', 'done'], none, true)).toBe('done');
  });
});

describe('the gate on a board', () => {
  it('puts the feature in review when its last story is done, and keeps the epic open', () => {
    const board = reload(storiesDone());
    expect(statusOf(board, 'LP-3')).toBe('to_review');
    expect(statusOf(board, 'LP-2')).toBe('in_progress');
    const entries = parseActivity(findIssue(board, 'LP-3')!.body);
    expect(entries.at(-1)!.heading).toBe('status rolled up: in_progress → to_review');
    expect(entries.at(-1)!.text).toBe('Every issue inside it is finished. It waits for review.');
  });

  it('keeps the dependents blocked until the review closes the feature', () => {
    const board = reload(storiesDone());
    expect(blockersOf(board, findIssue(board, 'LP-7')!).map((issue) => issue.id)).toEqual(['LP-3']);
  });

  it('offers the review to the assignee of the feature, ahead of new work', () => {
    const paths = storiesDone();
    createIssue(reload(paths), { type: 'user_story', title: 'Senior story', parentId: 'LP-6', assignee: 'RS-1' });
    const board = reload(paths);
    // LP-6 waits on LP-3, so give the senior an unblocked story elsewhere.
    createIssue(board, { type: 'feature', title: 'Other', parentId: 'LP-2' });
    createIssue(reload(paths), { type: 'user_story', title: 'Free story', parentId: 'LP-9', assignee: 'RS-1' });

    const senior = nextTasks(reload(paths), 'RS-1');
    expect(senior[0]!.issue.id).toBe('LP-3');
    expect(senior[0]!.stage).toBe('review');
    expect(ids(senior)).toContain('LP-10');
    expect(senior.find((task) => task.issue.id === 'LP-10')!.stage).toBe('work');

    expect(ids(nextTasks(reload(paths), 'RS-2'))).not.toContain('LP-3');
  });

  it('does not offer a gated feature while work inside it is open', () => {
    const paths = seed();
    setStatus(paths, 'LP-4', 'done');
    expect(ids(nextTasks(reload(paths), 'RS-1'))).not.toContain('LP-3');
    expect(ids(resumableTasks(reload(paths), 'RS-1'))).not.toContain('LP-3');
  });

  it('claims a review into the reviewing status, which the roll-up and check keep', () => {
    const paths = storiesDone();
    const board = reload(paths);
    const result = claimIssue(board, findIssue(board, 'LP-3')!, { assignee: 'RS-1' });
    expect(result.issue.status).toBe('in_review');

    const after = reload(paths);
    expect(boardRollups(after)).toEqual([]);
    const resumed = resumableTasks(after, 'RS-1');
    expect(ids(resumed)).toEqual(['LP-3']);
    expect(resumed[0]!.stage).toBe('review');
  });

  it('closes the feature on approval, unblocks the dependents and puts the epic in review', () => {
    const paths = storiesDone();
    claimIssue(reload(paths), findIssue(reload(paths), 'LP-3')!, { assignee: 'RS-1' });
    setStatus(paths, 'LP-7', 'done');
    // LP-6 is now also waiting for review, so approve LP-3 first.
    let board = reload(paths);
    expect(statusOf(board, 'LP-6')).toBe('to_review');
    board = setStatus(paths, 'LP-3', 'done');
    expect(statusOf(board, 'LP-2')).toBe('in_progress');

    board = setStatus(paths, 'LP-6', 'done');
    expect(statusOf(board, 'LP-2')).toBe('to_review');
    expect(statusOf(board, 'LP-1')).toBe('in_progress');
  });

  it('unblocks the work that waits on the feature only after approval', () => {
    const paths = storiesDone();
    const board = setStatus(paths, 'LP-3', 'done');
    expect(blockersOf(board, findIssue(board, 'LP-7')!)).toEqual([]);
  });

  it('reopens the feature when the reviewer adds a story, and offers the review again later', () => {
    const paths = storiesDone();
    claimIssue(reload(paths), findIssue(reload(paths), 'LP-3')!, { assignee: 'RS-1' });

    createIssue(reload(paths), { type: 'bug', title: 'Receipt total wrong', parentId: 'LP-3', assignee: 'RS-3' });
    let board = reload(paths);
    expect(statusOf(board, 'LP-3')).toBe('in_progress');
    const entries = parseActivity(findIssue(board, 'LP-3')!.body);
    expect(entries.at(-1)!.text).toBe('New work was added to it during review.');
    expect(() => assertReviewClosable(board, findIssue(board, 'LP-3')!)).toThrow(/still open: LP-8/);
    expect(ids(nextTasks(board, 'RS-1'))).not.toContain('LP-3');
    expect(ids(resumableTasks(board, 'RS-1'))).not.toContain('LP-3');

    board = setStatus(paths, 'LP-8', 'done');
    expect(statusOf(board, 'LP-3')).toBe('to_review');
    expect(nextTasks(board, 'RS-1')[0]!.issue.id).toBe('LP-3');
  });

  it('reopens the feature when an open issue is moved into it during review', () => {
    const paths = storiesDone();
    const board = reload(paths);
    moveIssue(board, findIssue(board, 'LP-7')!, { parentId: 'LP-3' });
    const after = reload(paths);
    // LP-4 and LP-5 are done, so the work inside LP-3 has begun.
    expect(statusOf(after, 'LP-3')).toBe('in_progress');
    expect(boardRollups(after)).toEqual([]);
  });

  it('rolls up the parent an issue left', () => {
    const paths = seed();
    setStatus(paths, 'LP-4', 'done');
    // LP-3 holds LP-4 (done) and LP-5 (open). Moving LP-5 out leaves only done work.
    const board = reload(paths);
    moveIssue(board, findIssue(board, 'LP-5')!, { parentId: 'LP-6' });
    expect(statusOf(reload(paths), 'LP-3')).toBe('to_review');
  });

  it('lets lpm move --status close a gated feature over open work', () => {
    const paths = seed();
    const board = setStatus(paths, 'LP-3', 'done');
    expect(statusOf(board, 'LP-3')).toBe('done');
  });
});

describe('check and fix with a gate', () => {
  it('moves a gated feature whose stories are done to the waiting status', () => {
    const paths = storiesDone();
    let board = reload(paths);
    moveIssue(board, findIssue(board, 'LP-3')!, { status: 'in_progress', rollUp: false });
    board = reload(paths);
    const problems = checkBoard(board).filter((problem) => problem.message.includes('for review'));
    expect(problems).toHaveLength(1);

    applyFixes(reload(paths));
    expect(statusOf(reload(paths), 'LP-3')).toBe('to_review');
  });

  it('warns about a review with no assignee', () => {
    const paths = storiesDone();
    let board = reload(paths);
    moveIssue(board, findIssue(board, 'LP-3')!, { assignee: null });
    board = reload(paths);
    const problems = checkBoard(board).filter((problem) => problem.message.includes('no assignee'));
    expect(problems).toHaveLength(1);
    expect(problems[0]!.fixable).toBe(false);
  });
});

describe('the review brief', () => {
  it('uses the review starter that lpm init wrote, and prints the handover notes of the children', () => {
    const paths = seed();
    addComment(reload(paths), 'LP-4', { body: 'Added the guest checkout form.', author: 'Junior' });
    setStatus(paths, 'LP-4', 'done');
    setStatus(paths, 'LP-5', 'done');

    const brief = instructionsFor(reload(paths), 'LP-3', { today: '2026-08-10' });
    expect(brief.stage).toBe('review');
    expect(brief.source.kind).toBe('board');
    expect(brief.source.name).toBe('review/default');
    expect(brief.source.path).toBe('.lpm/templates/review/default.md');
    expect(brief.text).toContain('# Review brief: LP-3');
    expect(brief.text).toContain('Added the guest checkout form.');
    expect(brief.text).toContain('No handover note was left on this issue.');
    // LP-6 depends on LP-3, so it waits for this review.
    expect(brief.text).toContain('**LP-6** Payment capture');
    expect(brief.warnings).toEqual([]);
  });

  it('keeps the review starter and the built-in review layout in step', () => {
    const shipped = readFileSync(
      fileURLToPath(new URL('../templates/review/default.md', import.meta.url)),
      'utf8',
    );
    expect(shipped.replace(/^(<% \/\*[\s\S]*?\*\/ %>\r?\n)+/, '')).toBe(BUILTIN_REVIEW_TEMPLATE);
  });

  it('uses the work layout while work inside the feature is open', () => {
    const paths = seed();
    const brief = instructionsFor(reload(paths), 'LP-3', { today: '2026-08-10' });
    expect(brief.stage).toBe('work');
  });
});

describe('the simulation with a gate', () => {
  it('offers the review after the last story, at no effort', () => {
    const paths = seed();
    const board = reload(paths);
    const run = simulateQueue(board, null, { today: '2026-08-10' });
    const order = run.steps.map((step) => `${step.issue.id}:${step.stage}`);
    expect(order.indexOf('LP-3:review')).toBeGreaterThan(order.indexOf('LP-5:work'));
    expect(order.indexOf('LP-7:work')).toBeGreaterThan(order.indexOf('LP-3:review'));
    expect(run.steps.find((step) => step.stage === 'review')!.effort).toBe(0);
    expect(order).toContain('LP-2:review');
  });
});

describe('the agent runner on a review', () => {
  const STATS = { model: null, effort: null, tools: [], wallMs: 1, tokens: null, cost: null };
  const OPTIONS: LoopOptions = {
    maxTasks: Infinity,
    includeUnassigned: false,
    includeParked: false,
    commit: 'none',
    dryRun: false,
    scope: null,
    today: '2026-08-10',
  };
  const git: GitDriver = { hasChanges: () => false, commitAll: () => 'sha' };

  it('claims the review, sends the review brief and closes the parent on approval', async () => {
    const paths = storiesDone();
    const requests: RunRequest[] = [];
    const runner: PiRunner = async (request) => {
      requests.push(request);
      return { completed: true, summary: 'approved', stats: STATS };
    };

    const report = await runAgentQueue(paths, 'RS-1', OPTIONS, { runner, git, now: () => '2026-08-10T00:00:00.000Z' });

    expect(requests.map((request) => `${request.issue.id}:${request.stage}`)).toEqual(['LP-3:review']);
    expect(requests[0]!.issue.status).toBe('in_review');
    expect(requests[0]!.brief).toContain('# Review brief');
    expect(report.steps[0]!.completed).toBe(true);
    const board = reload(paths);
    expect(statusOf(board, 'LP-3')).toBe('done');
    expect(ids(nextTasks(board, 'RS-2', { today: '2026-08-10' }))).toContain('LP-7');
  });

  it('leaves the parent open and unflagged when the reviewer adds a child issue', async () => {
    const paths = storiesDone();
    const runner: PiRunner = async (request) => {
      createIssue(reload(paths), {
        type: 'user_story',
        title: 'Guest receipt in PDF',
        parentId: request.issue.id,
        assignee: 'RS-3',
      });
      return { completed: true, summary: 'the receipt needs a PDF', stats: STATS };
    };

    const report = await runAgentQueue(paths, 'RS-1', OPTIONS, { runner, git, now: () => '2026-08-10T00:00:00.000Z' });

    expect(report.steps[0]!.completed).toBe(true);
    expect(report.steps[0]!.flagReason).toBeUndefined();
    const board = reload(paths);
    const feature = findIssue(board, 'LP-3')!;
    expect(feature.status).toBe('in_progress');
    expect(feature.flag).toBeFalsy();
    expect(listComments(board, 'LP-3').some((comment) => comment.body.includes('changes requested'))).toBe(true);
  });
});

describe('the shipped templates', () => {
  it('gate feature and epic in scrum, and epic in kanban', () => {
    const scrum = reload(makeBoard('scrum', 'LP', { gates: true })).config;
    expect(scrum.issue_types.feature!.rollup).toBe('review');
    expect(scrum.issue_types.epic!.rollup).toBe('review');
    expect(scrum.issue_types.program!.rollup).toBeUndefined();
    expect(scrum.statuses.filter((status) => status.review).map((status) => status.id)).toEqual([
      'to_review',
      'in_review',
    ]);

    const kanban = reload(makeBoard('kanban', 'LP', { gates: true })).config;
    expect(kanban.issue_types.epic!.rollup).toBe('review');
    expect(kanban.statuses.filter((status) => status.review).map((status) => status.id)).toEqual([
      'awaiting_review',
      'review',
    ]);
  });

  it('are removed by makeBoard unless a test asks for them', () => {
    const config = reload(makeBoard('scrum')).config;
    expect(config.issue_types.feature!.rollup).toBeUndefined();
    expect(config.statuses.map((status) => status.id)).toEqual([
      'backlog',
      'ready',
      'in_progress',
      'in_review',
      'done',
    ]);
  });
});

describe('config validation of the gate', () => {
  const base = (extra: { statuses?: string; feature?: string; resources?: boolean } = {}): string =>
    [
      'key_prefix: LP',
      'statuses:',
      extra.statuses ??
        [
          '  - { id: backlog, label: Backlog }',
          '  - { id: in_progress, label: In progress, active: true }',
          '  - { id: to_review, label: To review, review: true }',
          '  - { id: in_review, label: In review, active: true, review: true }',
          '  - { id: done, label: Done, terminal: true }',
        ].join('\n'),
      'issue_types:',
      '  feature:',
      '    label: Feature',
      extra.feature ?? '    rollup: review',
      '  story:',
      '    label: Story',
      'hierarchy: [feature, story]',
      ...(extra.resources
        ? ['resource_prefix: RS', 'resource_types:', '  person:', '    label: Person', '    rollup: review', 'resource_hierarchy: [person]']
        : []),
    ].join('\n');

  it('accepts a gate with a waiting status and a reviewing status', () => {
    expect(parseConfigText(base()).errors).toEqual([]);
  });

  it('refuses a gate without a waiting status or a reviewing status', () => {
    const statuses = [
      '  - { id: backlog, label: Backlog }',
      '  - { id: in_progress, label: In progress, active: true }',
      '  - { id: done, label: Done, terminal: true }',
    ].join('\n');
    const { errors } = parseConfigText(base({ statuses }));
    expect(errors.some((error) => error.includes('(the waiting status)'))).toBe(true);
    expect(errors.some((error) => error.includes('(the reviewing status)'))).toBe(true);
  });

  it('refuses a terminal review status', () => {
    const statuses = [
      '  - { id: backlog, label: Backlog }',
      '  - { id: in_progress, label: In progress, active: true }',
      '  - { id: done, label: Done, terminal: true, review: true }',
    ].join('\n');
    expect(parseConfigText(base({ statuses, feature: '    atomic: false' })).errors).toContain(
      'statuses.done: a review status cannot be terminal',
    );
  });

  it('refuses a gate on an atomic type', () => {
    const { errors } = parseConfigText(base({ feature: '    rollup: review\n    atomic: true' }));
    expect(errors.some((error) => error.startsWith('issue_types.feature.rollup: an atomic type'))).toBe(true);
  });

  it('refuses the key rollup on a resource type', () => {
    expect(parseConfigText(base({ resources: true })).errors).toContain(
      'resource_types.person.rollup: only issue types have a roll-up',
    );
  });
});
