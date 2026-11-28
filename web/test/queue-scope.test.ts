import { describe, expect, it } from 'vitest';
import { buildQueue, exclusionOf, queueScopes, toggleExclusion } from '$features/queue/queue.js';
import { board, config, issue } from './fixtures.js';

/**
 * The hierarchy filter and the editor of the key `queue_excluded`.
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
});

describe('exclusionOf', () => {
  it('names the nearest excluded issue in the parent chain', () => {
    const nodes = sample();
    const s3 = nodes.S3 as Parameters<typeof exclusionOf>[2];
    expect(exclusionOf(nodes, new Set(['E1']), s3)).toBe('E1');
    expect(exclusionOf(nodes, new Set(['F2', 'E1']), s3)).toBe('F2');
    expect(exclusionOf(nodes, new Set(['E2']), s3)).toBeNull();
  });
});

describe('queueScopes', () => {
  it('lists the issues that hold work units, in tree order, without the units', () => {
    const scopes = queueScopes(sample(), config, new Set());
    expect(scopes.map((scope) => [scope.issue.id, scope.level, scope.open])).toEqual([
      ['E1', 0, 4],
      ['F1', 1, 2],
      ['F2', 1, 2],
      ['E2', 0, 1],
      ['F3', 1, 1],
    ]);
  });

  it('marks the rows inside an excluded issue with the excluded id', () => {
    const scopes = queueScopes(sample(), config, new Set(['E1']));
    const by = Object.fromEntries(scopes.map((scope) => [scope.issue.id, scope.excludedBy]));
    expect(by).toEqual({ E1: 'E1', F1: 'E1', F2: 'E1', E2: null, F3: null });
  });
});

describe('toggleExclusion', () => {
  it('adds an id and drops the ids inside it', () => {
    expect(toggleExclusion(sample(), ['F1', 'F3'], 'E1')).toEqual(['F3', 'E1']);
  });

  it('removes an id that is excluded', () => {
    expect(toggleExclusion(sample(), ['E1', 'F3'], 'E1')).toEqual(['F3']);
  });

  it('does not change a row that an excluded ancestor covers', () => {
    expect(toggleExclusion(sample(), ['E1'], 'F1')).toEqual(['E1']);
  });
});
