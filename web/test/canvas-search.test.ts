import { describe, expect, it } from 'vitest';
import { findBinding } from '$lib/shortcuts/bindings.js';
import type { CanvasVisibility } from '$features/canvas/visibility.js';
import {
  FOCUS_FILL,
  FOCUS_ZOOM,
  SEARCH_LIMIT,
  TRAVEL_ZOOM,
  focusZoom,
  matchScore,
  searchHits,
  targetNodes,
  targetRect,
  travelZoom,
  type FlowBox,
} from '$features/canvas/search.js';
import { board, config, issue, sampleBoard } from './fixtures.js';

/**
 * The quick search of the canvas: which documents a query suggests, in which
 * order, and where the camera goes after a pick.
 */
const hits = (
  query: string,
  visibility: Record<string, CanvasVisibility> = {},
  nodes = sampleBoard(),
) =>
  searchHits({
    nodes,
    config,
    kind: 'issue',
    visibility: new Map(Object.entries(visibility)),
    query,
  });

describe('matching a query', () => {
  it('scores an exact id, then an id prefix, then a title start, then a substring', () => {
    expect(matchScore('LP-12', 'Login form', 'lp-12')).toBe(0);
    expect(matchScore('LP-12', 'Login form', 'lp-1')).toBe(1);
    expect(matchScore('LP-12', 'Login form', 'form')).toBe(2);
    expect(matchScore('LP-12', 'Login form', 'gin')).toBe(3);
  });

  it('takes a bare number for the number of an id', () => {
    expect(matchScore('LP-12', 'Login form', '12')).toBe(0);
    expect(matchScore('LP-112', 'Login form', '12')).toBe(3);
  });

  it('matches when each word occurs somewhere, in any order', () => {
    expect(matchScore('LP-12', 'Login form', 'form lp')).toBe(4);
    expect(matchScore('LP-12', 'Login form', 'form signup')).toBeNull();
  });

  it('matches nothing for an empty query', () => {
    expect(matchScore('LP-12', 'Login form', '   ')).toBeNull();
  });
});

describe('the suggestions', () => {
  const nodes = board(
    issue('P', 'program', null, { title: 'Payments' }),
    issue('E1', 'epic', 'P', { title: 'Checkout flow' }),
    issue('E2', 'epic', 'P', { title: 'Refund flow' }),
    issue('E10', 'epic', 'P', { title: 'Invoices' }),
  );

  it('puts the best match first', () => {
    expect(hits('e1', {}, nodes).map((hit) => hit.id)).toEqual(['E1', 'E10']);
  });

  it('puts a drawn document before a hidden one with the same score', () => {
    const result = hits('flow', { E2: 'drawn' }, nodes);
    expect(result.map((hit) => [hit.id, hit.state])).toEqual([
      ['E2', 'drawn'],
      ['E1', 'absent'],
    ]);
  });

  it('carries the type label of each document', () => {
    expect(hits('payments', {}, nodes)[0]).toMatchObject({ id: 'P', typeLabel: 'Program' });
  });

  it('lists only the collection of the view', () => {
    const result = searchHits({
      nodes,
      config,
      kind: 'template',
      visibility: new Map(),
      query: 'flow',
    });
    expect(result).toEqual([]);
  });

  it('stops at the limit', () => {
    const many = board(
      ...Array.from({ length: SEARCH_LIMIT + 3 }, (_, n) => issue(`S${n}`, 'program', null)),
    );
    expect(hits('s', {}, many)).toHaveLength(SEARCH_LIMIT);
  });
});

describe('where the camera goes', () => {
  const box = (
    id: string,
    x: number,
    y: number,
    extra: Partial<FlowBox> = {},
  ): FlowBox => ({ id, position: { x, y }, width: 100, height: 40, data: {}, ...extra });

  it('goes to the absolute box of a node inside a frame', () => {
    const nodes = [box('F', 200, 100, { width: 400, height: 300 }), box('S', 20, 30, { parentId: 'F' })];
    expect(targetRect(nodes, 'S')).toEqual({ x: 220, y: 130, width: 100, height: 40 });
  });

  it('goes to the box around the nodes that carry a badge', () => {
    const nodes = [
      box('S1', 0, 0, { data: { lineage: [{ id: 'F1' }] } }),
      box('S2', 300, 100, { data: { lineage: [{ id: 'F1' }] } }),
      box('S3', 900, 900),
    ];
    expect(targetNodes(nodes, 'F1').map((node) => node.id)).toEqual(['S1', 'S2']);
    expect(targetRect(nodes, 'F1')).toEqual({ x: 0, y: 0, width: 400, height: 140 });
  });

  it('goes nowhere for a document that the canvas does not draw', () => {
    expect(targetRect([box('S1', 0, 0)], 'GONE')).toBeNull();
  });

  it('zooms to show the target whole, within the travel limits', () => {
    const view = { width: 1000, height: 600 };
    expect(travelZoom({ x: 0, y: 0, width: 100, height: 40 }, view)).toBe(TRAVEL_ZOOM.max);
    expect(travelZoom({ x: 0, y: 0, width: 2000, height: 300 }, view)).toBeCloseTo(0.3);
    expect(travelZoom({ x: 0, y: 0, width: 100000, height: 10 }, view)).toBe(TRAVEL_ZOOM.min);
  });
});

describe('the shortcut', () => {
  it('binds / to the quick search', () => {
    // The suite runs in Node, which has no KeyboardEvent. findBinding reads four fields.
    const event = { key: '/', ctrlKey: false, metaKey: false, shiftKey: false } as KeyboardEvent;
    const binding = findBinding(event);
    expect(binding?.id).toBe('search');
  });
});

describe('the zoom of a focus request', () => {
  const view = { width: 1000, height: 600 };

  it('draws one node larger than the quick search does', () => {
    const node = { x: 0, y: 0, width: 264, height: 96 };
    expect(focusZoom(node, view)).toBe(FOCUS_ZOOM.max);
    expect(focusZoom(node, view)).toBeGreaterThan(travelZoom(node, view));
  });

  it('fits a large frame into the share FOCUS_FILL of the canvas', () => {
    const frame = { x: 0, y: 0, width: 2000, height: 300 };
    expect(focusZoom(frame, view)).toBeCloseTo((1000 * FOCUS_FILL) / 2000);
  });

  it('stops at the minimum zoom for a very large target', () => {
    expect(focusZoom({ x: 0, y: 0, width: 100000, height: 10 }, view)).toBe(FOCUS_ZOOM.min);
  });
});
