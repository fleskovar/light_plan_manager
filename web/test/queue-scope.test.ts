import { describe, expect, it } from 'vitest';
import { leaveOutOfQueue, offerInQueue, type QueueScopeLists } from '$shared';
import { buildQueue, parentLookup, queueScopes, queueTree } from '$features/queue/queue.js';
import { differsLabel, editorRows, scopeSummary, toggleAll } from '$features/queue/queue-editor.js';
import { board, config, issue } from './fixtures.js';

/**
 * The hierarchy filter, and the editor of the keys `queue_excluded` and
 * `queue_included`.
 *
 *   E1 > F1 > S1 (in progress), S2
 *   E1 > F2 > S3 (waiting on S4), S4
 *   E2 > F3 > S5
 */
const sample = () =>
  board(
    issue('E1', 'epic', null),
    issue('F1', 'feature', 'E1'),
    issue('S1', 'user_story', 'F1', { status: 'in_progress' }),
    issue('S2', 'user_story', 'F1'),
    issue('F2', 'feature', 'E1'),
    issue('S3', 'user_story', 'F2', { dependsOn: ['S4'] }),
    issue('S4', 'user_story', 'F2'),
    issue('E2', 'epic', null),
    issue('F3', 'feature', 'E2'),
    issue('S5', 'user_story', 'F3'),
  );

const lists = (excluded: string[] = [], included: string[] = []): QueueScopeLists => ({
  excluded,
  included,
});

const ids = (cards: { issue: { id: string } }[]): string[] => cards.map((card) => card.issue.id);

describe('buildQueue under one part of the plan', () => {
  it('shows only the work inside the chosen issue', () => {
    const queue = buildQueue(sample(), config, { under: 'F2' });
    expect(ids(queue.ready)).toEqual(['S4']);
    expect(ids(queue.blocked)).toEqual(['S3']);
    expect(ids(queue.active)).toEqual([]);
  });

  it('shows the whole board for an id the board does not hold', () => {
    const queue = buildQueue(sample(), config, { under: 'NOPE' });
    expect(ids(queue.ready).sort()).toEqual(['S2', 'S4', 'S5']);
  });
});

describe('buildQueue with excluded issues', () => {
  it('does not offer or list as waiting the work inside an excluded issue', () => {
    const queue = buildQueue(sample(), { ...config, queueExcluded: ['E1'] });
    expect(ids(queue.ready)).toEqual(['S5']);
    expect(ids(queue.blocked)).toEqual([]);
  });

  it('keeps the work in progress inside an excluded issue', () => {
    const queue = buildQueue(sample(), { ...config, queueExcluded: ['F1'] });
    expect(ids(queue.active)).toEqual(['S1']);
    expect(ids(queue.ready)).not.toContain('S2');
  });

  it('offers the work inside an exception of an excluded issue', () => {
    const queue = buildQueue(sample(), { ...config, queueExcluded: ['E1'], queueIncluded: ['F2'] });
    expect(ids(queue.ready).sort()).toEqual(['S4', 'S5']);
    expect(ids(queue.blocked)).toEqual(['S3']);
  });
});

describe('queueScopes', () => {
  it('lists the issues that hold work units, in tree order, without the units', () => {
    const scopes = queueScopes(sample(), config, lists());
    expect(scopes.map((scope) => [scope.issue.id, scope.level, scope.open])).toEqual([
      ['E1', 0, 4],
      ['F1', 1, 2],
      ['F2', 1, 2],
      ['E2', 0, 1],
      ['F3', 1, 1],
    ]);
  });

  it('marks the rows inside an excluded issue with the excluded id', () => {
    const scopes = queueScopes(sample(), config, lists(['E1']));
    const by = Object.fromEntries(scopes.map((scope) => [scope.issue.id, scope.excludedBy]));
    expect(by).toEqual({ E1: 'E1', F1: 'E1', F2: 'E1', E2: null, F3: null });
  });
});

describe('queueTree', () => {
  it('adds the open work units below the issues that hold them', () => {
    const tree = queueTree(sample(), config, lists());
    expect(tree.map((row) => [row.issue.id, row.level, row.unit])).toEqual([
      ['E1', 0, false],
      ['F1', 1, false],
      ['S1', 2, true],
      ['S2', 2, true],
      ['F2', 1, false],
      ['S3', 2, true],
      ['S4', 2, true],
      ['E2', 0, false],
      ['F3', 1, false],
      ['S5', 2, true],
    ]);
  });

  it('leaves out a finished work unit, unless a key names it', () => {
    const nodes = { ...sample(), S2: issue('S2', 'user_story', 'F1', { status: 'done' }) };
    const rows = (excluded: string[]) =>
      queueTree(nodes, config, lists(excluded)).map((row) => row.issue.id);
    expect(rows([])).not.toContain('S2');
    expect(rows(['S2'])).toContain('S2');
  });

  it('counts what is switched the other way inside each issue', () => {
    const tree = queueTree(sample(), config, lists(['E1', 'S3'], ['F2']));
    const of = (id: string) => tree.find((row) => row.issue.id === id)!;
    expect([of('E1').excludedBy, differsLabel(of('E1'))]).toEqual(['E1', '1 on inside']);
    expect([of('F1').excludedBy, differsLabel(of('F1'))]).toEqual(['E1', null]);
    expect([of('F2').excludedBy, differsLabel(of('F2'))]).toEqual([null, '1 off inside']);
    expect(of('S4').excludedBy).toBeNull();
  });
});

describe('the boxes of the editor', () => {
  const parentOf = parentLookup(sample());

  it('adds an id and drops the ids inside it', () => {
    expect(leaveOutOfQueue('E1', lists(['F1', 'F3']), parentOf)).toEqual(lists(['F3', 'E1']));
  });

  it('removes an id that is excluded', () => {
    expect(offerInQueue('E1', lists(['E1', 'F3']), parentOf)).toEqual(lists(['F3']));
  });

  it('switches on a row that an excluded ancestor covers, and leaves the ancestor off', () => {
    expect(offerInQueue('F1', lists(['E1']), parentOf)).toEqual(lists(['E1'], ['F1']));
    expect(leaveOutOfQueue('F1', lists(['E1'], ['F1']), parentOf)).toEqual(lists(['E1']));
  });
});

describe('the rows of the editor', () => {
  const tree = queueTree(sample(), config, lists());
  const shown = (search = '', toggled: Record<string, boolean> = {}) =>
    editorRows(tree, { config, search, toggled }).map((row) => row.issue.id);

  it('starts with the epics open and the features folded', () => {
    expect(shown()).toEqual(['E1', 'F1', 'F2', 'E2', 'F3']);
  });

  it('follows the chevrons', () => {
    expect(shown('', { E1: false, F3: true })).toEqual(['E1', 'E2', 'F3', 'S5']);
    expect(shown('', toggleAll(tree, true))).toHaveLength(tree.length);
    expect(shown('', toggleAll(tree, false))).toEqual(['E1', 'E2']);
  });

  it('keeps a match with the rows above it', () => {
    expect(shown('s3')).toEqual(['E1', 'F2', 'S3']);
    expect(shown('epic')).toEqual(['E1', 'E2']);
    expect(shown('nothing')).toEqual([]);
  });

  it('shows the rest of a filtered branch after the reader opens it', () => {
    expect(shown('s3', { F2: true })).toEqual(['E1', 'F2', 'S3', 'S4']);
    expect(shown('f1', { F1: true })).toEqual(['E1', 'F1', 'S1', 'S2']);
  });
});

describe('the heading of the panel', () => {
  it('counts the excluded parts and the exceptions', () => {
    expect(scopeSummary(lists(['E1']))).toBe('1 part of the plan excluded');
    expect(scopeSummary(lists(['E1', 'F3'], ['F2']))).toBe(
      '2 parts of the plan excluded, 1 offered inside',
    );
  });
});
