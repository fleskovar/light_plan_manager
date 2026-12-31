import { describe, expect, it } from 'vitest';
import type { ConfigDto } from '$shared';
import { workBranchIn } from '$lib/board/work-branch.js';
import { board, config, issue, period } from './fixtures.js';

const ruled: ConfigDto = {
  ...config,
  types: { ...config.types, feature: { ...config.types.feature!, branch: { name: 'feature/{id}', base: 'main' } } },
};

describe('workBranchIn', () => {
  const nodes = board(
    issue('LP-2', 'epic', null),
    issue('LP-3', 'feature', 'LP-2'),
    issue('LP-5', 'user_story', 'LP-3'),
    issue('new:1', 'feature', 'LP-2'),
    issue('new:2', 'user_story', 'new:1'),
    issue('new:3', 'user_story', 'LP-3'),
    period('SP-1', '2026-08-01', '2026-08-14'),
  );
  const name = (id: string, from = ruled) => workBranchIn(nodes, from, nodes[id]!)?.name ?? null;

  it('shows the branch of the feature on a story in it (13)', () => {
    expect(workBranchIn(nodes, ruled, nodes['LP-5']!)).toEqual({ name: 'feature/LP-3', base: 'main' });
    expect(name('new:3')).toBe('feature/LP-3');
  });

  it('shows nothing without a rule, for a period, and before the feature has its id', () => {
    expect([name('LP-2'), name('SP-1'), name('new:1'), name('new:2'), name('LP-5', config)]).toEqual([null, null, null, null, null]);
  });
});
