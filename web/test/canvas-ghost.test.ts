import { describe, expect, it } from 'vitest';
import { flowSelection } from '$features/canvas/Canvas.svelte.js';
import { GHOST_GAP, ghostPlacement, ghostReason, ghostView, needsGhost } from '$features/canvas/ghost.js';
import { NODE_HEIGHT, NODE_WIDTH } from '$features/canvas/model.js';
import type { FlowBox } from '$features/canvas/search.js';
import { sampleBoard } from './fixtures.js';

/**
 * The ghost of a hidden document stands beside the nearest drawn node above
 * it. The sample board is P > E > F1, F2, with S1 and S2 under F1 and S3 and
 * S4 under F2.
 */
const box = (id: string, x: number, y: number, parentId?: string): FlowBox => ({
  id,
  parentId,
  position: { x, y },
  width: 200,
  height: 80,
  data: {},
});

const centre = { x: 1000, y: 500 };

describe('where the ghost stands', () => {
  it('stands to the right of the nearest drawn ancestor', () => {
    const flow = [box('E', 0, 0), box('F2', 300, 40)];
    expect(ghostPlacement(flow, sampleBoard(), 'S3', centre)).toEqual({
      position: { x: 300 + 200 + GHOST_GAP, y: 40 },
      anchor: 'F2',
    });
  });

  it('skips an ancestor that the canvas does not draw', () => {
    const flow = [box('E', 10, 20)];
    expect(ghostPlacement(flow, sampleBoard(), 'S3', centre).anchor).toBe('E');
  });

  it('reads the position of an ancestor inside a frame as an absolute position', () => {
    const flow = [box('E', 100, 100), box('F2', 20, 30, 'E')];
    expect(ghostPlacement(flow, sampleBoard(), 'S3', centre).position).toEqual({
      x: 120 + 200 + GHOST_GAP,
      y: 130,
    });
  });

  it('stands at the centre of the visible canvas when no ancestor is drawn', () => {
    expect(ghostPlacement([box('S1', 0, 0)], sampleBoard(), 'S3', centre)).toEqual({
      position: { x: centre.x - NODE_WIDTH / 2, y: centre.y - NODE_HEIGHT / 2 },
      anchor: null,
    });
  });
});

describe('what the camera shows', () => {
  it('holds the ghost and its anchor', () => {
    const rect = ghostView({ x: 300, y: 0 }, { x: 0, y: 50, width: 200, height: 80 });
    expect(rect).toEqual({ x: 0, y: 0, width: 300 + NODE_WIDTH, height: Math.max(NODE_HEIGHT, 130) });
  });

  it('holds the ghost alone without an anchor', () => {
    expect(ghostView({ x: 5, y: 6 }, null)).toEqual({ x: 5, y: 6, width: NODE_WIDTH, height: NODE_HEIGHT });
  });
});

describe('which documents get a ghost', () => {
  it.each([
    ['absent', true],
    ['folded', true],
    ['outside', true],
    ['drawn', false],
    ['badge', false],
  ] as const)('a document in the state %s: %s', (state, expected) => {
    expect(needsGhost(state)).toBe(expected);
  });

  it('names the reason under the title', () => {
    expect(ghostReason('folded', 'F2')).toBe('Folded inside F2');
    expect(ghostReason('absent', 'F2')).toBe('Not in the view · under F2');
    expect(ghostReason('absent', null)).toBe('Not in the view');
    expect(ghostReason('outside', 'E')).toBe('Outside the active item');
  });
});

describe('the selection that SvelteFlow reports', () => {
  it('keeps a selected document that the canvas does not draw', () => {
    // A drawn node A was selected, then a row selected the hidden S3. The
    // canvas deselects A, and SvelteFlow reports no selected node.
    expect(flowSelection(['S3'], new Set(['A']), [])).toEqual(['S3']);
  });

  it('replaces the drawn part of the selection with the reported nodes', () => {
    expect(flowSelection(['A', 'S3'], new Set(['A', 'B']), ['B'])).toEqual(['S3', 'B']);
  });
});
