import { describe, expect, it } from 'vitest';
import { applyChange, replay } from '$lib/board/working.js';
import { applyStatusRollup } from '$lib/board/rollup.js';
import { NodeIndexImpl } from '$lib/board/index.js';
import { board, config, gatedConfig, issue, sampleBoard } from './fixtures.js';

/**
 * The screen has to agree with what the engine will do on push: closing the
 * last story in a feature closes the feature. @see src/shared/rollup.ts
 */

const statusOf = (nodes: ReturnType<typeof sampleBoard>, id: string): string =>
  (nodes[id] as { status: string }).status;

const finish = (id: string) =>
  ({ kind: 'update', id, nodeKind: 'issue', patch: { status: 'done' } }) as const;

describe('applyStatusRollup', () => {
  it('closes the containers when the last story is finished', () => {
    const nodes = board(
      issue('E', 'epic', null),
      issue('F', 'feature', 'E'),
      issue('S1', 'user_story', 'F', { status: 'done' }),
      issue('S2', 'user_story', 'F', { status: 'done' }),
    );
    expect(applyStatusRollup(nodes, 'S2', config)).toEqual(['F', 'E']);
    expect(statusOf(nodes, 'F')).toBe('done');
    expect(statusOf(nodes, 'E')).toBe('done');
  });

  it('leaves a container alone when no work inside it has started', () => {
    const nodes = board(
      issue('E', 'epic', null),
      issue('F', 'feature', 'E'),
      issue('S1', 'user_story', 'F'),
      issue('S2', 'user_story', 'F'),
    );
    expect(applyStatusRollup(nodes, 'S1', config)).toEqual([]);
    expect(statusOf(nodes, 'F')).toBe('backlog');
  });

  it('starts the containers when a story starts', () => {
    const nodes = board(
      issue('E', 'epic', null),
      issue('F', 'feature', 'E'),
      issue('S1', 'user_story', 'F', { status: 'in_progress' }),
      issue('S2', 'user_story', 'F'),
    );
    expect(applyStatusRollup(nodes, 'S1', config)).toEqual(['F', 'E']);
    expect(statusOf(nodes, 'F')).toBe('in_progress');
    expect(statusOf(nodes, 'E')).toBe('in_progress');
  });

  it('agrees with itself whether or not an index is passed', () => {
    const withIndex = sampleBoard();
    const without = sampleBoard();
    (withIndex.S2 as { status: string }).status = 'done';
    (without.S2 as { status: string }).status = 'done';
    expect(applyStatusRollup(withIndex, 'S2', config, new NodeIndexImpl(withIndex))).toEqual(
      applyStatusRollup(without, 'S2', config),
    );
  });
});

describe('applyStatusRollup with a review gate', () => {
  const gated = gatedConfig('feature');

  it('moves a gated feature to the waiting status, and leaves the epic open', () => {
    const nodes = board(
      issue('E', 'epic', null, { status: 'in_progress' }),
      issue('F', 'feature', 'E', { status: 'in_progress' }),
      issue('S1', 'user_story', 'F', { status: 'done' }),
      issue('S2', 'user_story', 'F', { status: 'done' }),
    );
    expect(applyStatusRollup(nodes, 'S2', gated)).toEqual(['F']);
    expect(statusOf(nodes, 'F')).toBe('to_review');
    expect(statusOf(nodes, 'E')).toBe('in_progress');
  });

  it('keeps a claimed review in the reviewing status', () => {
    const nodes = board(
      issue('F', 'feature', null, { status: 'in_review' }),
      issue('S1', 'user_story', 'F', { status: 'done' }),
    );
    expect(applyStatusRollup(nodes, 'S1', gated)).toEqual([]);
    expect(statusOf(nodes, 'F')).toBe('in_review');
  });

  it('reopens a feature in review when a story is added', () => {
    const nodes = board(
      issue('F', 'feature', null, { status: 'in_review' }),
      issue('S1', 'user_story', 'F', { status: 'done' }),
      issue('S2', 'user_story', 'F'),
    );
    expect(applyStatusRollup(nodes, 'S2', gated)).toEqual(['F']);
    expect(statusOf(nodes, 'F')).toBe('in_progress');
  });

  it('closes an ungated feature as before', () => {
    const nodes = board(
      issue('F', 'feature', null, { status: 'in_progress' }),
      issue('S1', 'user_story', 'F', { status: 'done' }),
    );
    expect(applyStatusRollup(nodes, 'S1', gatedConfig())).toEqual(['F']);
    expect(statusOf(nodes, 'F')).toBe('done');
  });
});

describe('applyStatusRollup with completion conditions', () => {
  const conditions = (verified: boolean) => ({ conditions: { count: 1, verified } });
  const family = (story: object, feature: object = {}) =>
    board(
      issue('F', 'feature', null, { status: 'in_progress', ...feature }),
      issue('S1', 'user_story', 'F', { status: 'done', ...story }),
    );

  it('keeps the parent open until the conditions of the last story pass', () => {
    const open = family(conditions(false));
    expect(applyStatusRollup(open, 'S1', gatedConfig())).toEqual([]);
    expect(statusOf(open, 'F')).toBe('in_progress');
    const passed = family(conditions(true));
    expect(applyStatusRollup(passed, 'S1', gatedConfig())).toEqual(['F']);
    expect(statusOf(passed, 'F')).toBe('done');
  });

  it('sends a parent with conditions to review, although its type has no gate', () => {
    const nodes = family({}, conditions(false));
    expect(applyStatusRollup(nodes, 'S1', gatedConfig())).toEqual(['F']);
    expect(statusOf(nodes, 'F')).toBe('to_review');
  });

  it('asks for the conditions again when an edit changes the status', () => {
    const nodes = family(conditions(true));
    const edit = (status: string) =>
      applyChange(nodes, { kind: 'update', id: 'S1', nodeKind: 'issue', patch: { status } }, gatedConfig());
    edit('done');
    expect(nodes.S1).toMatchObject({ conditions: { verified: true } });
    edit('in_progress');
    edit('done');
    expect(nodes.S1).toMatchObject({ status: 'done', conditions: { verified: false } });
    expect(statusOf(nodes, 'F')).toBe('in_progress');
  });
});

describe('applyChange', () => {
  it('rolls the status up as an edit is queued', () => {
    const nodes = sampleBoard();
    applyChange(nodes, finish('S2'), config);
    expect(statusOf(nodes, 'F1')).toBe('done');
    // The other feature still has open work, so the epic starts and stays open.
    expect(statusOf(nodes, 'E')).toBe('in_progress');
  });

  it('reopens a container when work inside it is reopened', () => {
    const nodes = sampleBoard();
    applyChange(nodes, finish('S2'), config);
    applyChange(
      nodes,
      { kind: 'update', id: 'S1', nodeKind: 'issue', patch: { status: 'in_progress' } },
      config,
    );
    expect(statusOf(nodes, 'F1')).toBe('in_progress');
  });

  it('reopens a container when a new issue is created inside it', () => {
    const nodes = sampleBoard();
    applyChange(nodes, finish('S2'), config);
    applyChange(
      nodes,
      {
        kind: 'create',
        id: 'new:1',
        nodeKind: 'issue',
        patch: { type: 'user_story', title: 'One more', parentId: 'F1' },
      },
      config,
    );
    expect(statusOf(nodes, 'F1')).toBe('in_progress');
  });

  it('replays a queue to the same board the applier produced live', () => {
    const live = sampleBoard();
    applyChange(live, finish('S2'), config);
    const replayed = replay(Object.values(sampleBoard()), [finish('S2')], config);
    expect(replayed).toEqual(live);
  });
});
