import { appendFileSync, readFileSync } from 'node:fs';
import { afterAll, describe, expect, it } from 'vitest';
import type { BoardPaths } from '../src/core/index.js';
import {
  boardTemplateText,
  checkBoard,
  createIssue,
  findIssue,
  isExcludedFromQueue,
  nextTasks,
  parseConfigText,
  queueExcludedOf,
  queueIncludedOf,
  setQueueExcluded,
  setQueueScope,
  simulateQueue,
} from '../src/core/index.js';
import { leaveOutOfQueue, offerInQueue } from '../src/shared/index.js';
import { cleanupBoards, makeBoard, reload } from './helpers.js';

afterAll(cleanupBoards);

const TODAY = '2026-08-10';

/**
 * program LP-1
 *   epic LP-2 > feature LP-3 > stories LP-4, LP-5
 *   epic LP-6 > feature LP-7 > story LP-8
 */
function seed(): BoardPaths {
  const paths = makeBoard('scrum', 'LP');
  createIssue(reload(paths), { type: 'program', title: 'Shop' });
  createIssue(reload(paths), { type: 'epic', title: 'Checkout', parentId: 'LP-1' });
  createIssue(reload(paths), { type: 'feature', title: 'Guest flow', parentId: 'LP-2' });
  createIssue(reload(paths), { type: 'user_story', title: 'Guest checkout', parentId: 'LP-3' });
  createIssue(reload(paths), { type: 'user_story', title: 'Guest receipt', parentId: 'LP-3' });
  createIssue(reload(paths), { type: 'epic', title: 'Reporting', parentId: 'LP-1' });
  createIssue(reload(paths), { type: 'feature', title: 'Exports', parentId: 'LP-6' });
  createIssue(reload(paths), { type: 'user_story', title: 'CSV export', parentId: 'LP-7' });
  return paths;
}

const offered = (paths: BoardPaths): string[] =>
  nextTasks(reload(paths), null, { today: TODAY })
    .map((candidate) => candidate.issue.id)
    .sort();

describe('the key `queue_excluded`', () => {
  it('is an empty list when the key is absent', () => {
    const paths = makeBoard('scrum', 'LP');
    const text = readFileSync(paths.configPath, 'utf8');
    expect(queueExcludedOf(parseConfigText(text).config!)).toEqual([]);
    expect(queueExcludedOf(parseConfigText(`${text}\nqueue_excluded: [LP-1, LP-1, LP-2]\n`).config!)).toEqual([
      'LP-1',
      'LP-2',
    ]);
  });

  it('refuses a value that is not a list', () => {
    const paths = makeBoard('scrum', 'LP');
    const parsed = parseConfigText(`${readFileSync(paths.configPath, 'utf8')}\nqueue_excluded: LP-1\n`);
    expect(parsed.config).toBeNull();
    expect(parsed.errors.join(' ')).toContain('queue_excluded');
  });
});

describe('setQueueExcluded', () => {
  it('writes the list, and an empty list leaves the file as it was', () => {
    const paths = seed();
    const before = readFileSync(paths.configPath, 'utf8');

    expect(setQueueExcluded(paths, ['LP-2'])).toEqual({ excluded: ['LP-2'], previous: [], changed: true });
    expect(readFileSync(paths.configPath, 'utf8')).toContain('queue_excluded: [LP-2]\n');
    expect(setQueueExcluded(paths, ['LP-2'])).toMatchObject({ changed: false });

    setQueueExcluded(paths, ['LP-2', 'LP-7']);
    expect(queueExcludedOf(reload(paths).config)).toEqual(['LP-2', 'LP-7']);

    setQueueExcluded(paths, []);
    expect(readFileSync(paths.configPath, 'utf8')).toBe(before);
  });

  it('replaces a block list that a person wrote, and keeps their comment', () => {
    const paths = seed();
    appendFileSync(paths.configPath, '\n# mine\nqueue_excluded:\n  - LP-2\n  - LP-6\n# after\n');
    setQueueExcluded(paths, ['LP-7']);
    const text = readFileSync(paths.configPath, 'utf8');
    expect(text).toContain('# mine\nqueue_excluded: [LP-7]\n# after\n');
  });

  it('refuses an id that names no issue', () => {
    const paths = seed();
    expect(() => setQueueExcluded(paths, ['LP-99'])).toThrow(/LP-99/);
    expect(queueExcludedOf(reload(paths).config)).toEqual([]);
  });

  it('is left out of a board template', () => {
    const paths = seed();
    setQueueExcluded(paths, ['LP-2']);
    expect(boardTemplateText(readFileSync(paths.configPath, 'utf8'))).not.toContain('queue_excluded');
  });
});

describe('the queue', () => {
  it('does not offer the work inside an excluded issue', () => {
    const paths = seed();
    expect(offered(paths)).toEqual(['LP-4', 'LP-5', 'LP-8']);

    setQueueExcluded(paths, ['LP-2']);
    expect(offered(paths)).toEqual(['LP-8']);

    setQueueExcluded(paths, ['LP-5']);
    expect(offered(paths)).toEqual(['LP-4', 'LP-8']);
  });

  it('answers isExcludedFromQueue for the issue and for the issues inside it', () => {
    const paths = seed();
    setQueueExcluded(paths, ['LP-3']);
    const board = reload(paths);
    expect(isExcludedFromQueue(board, findIssue(board, 'LP-3')!)).toBe(true);
    expect(isExcludedFromQueue(board, findIssue(board, 'LP-4')!)).toBe(true);
    expect(isExcludedFromQueue(board, findIssue(board, 'LP-2')!)).toBe(false);
    expect(isExcludedFromQueue(board, findIssue(board, 'LP-8')!)).toBe(false);
  });

  it('reports excluded work as skipped in a simulation', () => {
    const paths = seed();
    setQueueExcluded(paths, ['LP-6']);
    const run = simulateQueue(reload(paths), null, { today: TODAY });
    expect(run.steps.map((step) => step.issue.id)).toEqual(expect.not.arrayContaining(['LP-8']));
    expect(run.skipped.find((skip) => skip.issue.id === 'LP-8')?.reason).toBe('excluded');
  });
});

describe('the key `queue_included`', () => {
  it('offers an issue although its epic is excluded', () => {
    const paths = seed();
    createIssue(reload(paths), { type: 'feature', title: 'Saved carts', parentId: 'LP-2' });
    createIssue(reload(paths), { type: 'user_story', title: 'Save a cart', parentId: 'LP-9' });

    setQueueScope(paths, { excluded: ['LP-2'], included: ['LP-3'] });
    expect(offered(paths)).toEqual(['LP-4', 'LP-5', 'LP-8']);

    // Work that joins the epic later stays out, and work that joins the feature is offered.
    createIssue(reload(paths), { type: 'feature', title: 'Gift cards', parentId: 'LP-2' });
    createIssue(reload(paths), { type: 'user_story', title: 'Buy a card', parentId: 'LP-11' });
    createIssue(reload(paths), { type: 'user_story', title: 'Guest address', parentId: 'LP-3' });
    expect(offered(paths)).toEqual(['LP-13', 'LP-4', 'LP-5', 'LP-8']);
  });

  it('lets the nearest listed issue decide', () => {
    const paths = seed();
    setQueueScope(paths, { excluded: ['LP-2', 'LP-5'], included: ['LP-3'] });
    expect(offered(paths)).toEqual(['LP-4', 'LP-8']);
    const run = simulateQueue(reload(paths), null, { today: TODAY });
    expect(run.skipped.find((skip) => skip.issue.id === 'LP-5')?.reason).toBe('excluded');
  });

  it('counts an id in both lists as excluded', () => {
    const paths = seed();
    appendFileSync(paths.configPath, '\nqueue_excluded: [LP-3]\nqueue_included: [LP-3]\n');
    expect(offered(paths)).toEqual(['LP-8']);
  });

  it('writes both keys, and empty lists leave the file as it was', () => {
    const paths = seed();
    const before = readFileSync(paths.configPath, 'utf8');
    setQueueScope(paths, { excluded: ['LP-2'], included: ['LP-3'] });
    const text = readFileSync(paths.configPath, 'utf8');
    expect(text).toContain('queue_excluded: [LP-2]\n');
    expect(text).toContain('queue_included: [LP-3]\n');
    expect(boardTemplateText(text)).not.toMatch(/queue_(ex|in)cluded/);

    setQueueScope(paths, { excluded: [], included: [] });
    expect(readFileSync(paths.configPath, 'utf8')).toBe(before);
  });

  it('drops an id that no excluded ancestor covers', () => {
    const paths = seed();
    expect(setQueueScope(paths, { excluded: ['LP-2'], included: ['LP-3', 'LP-7'] }).included).toEqual(['LP-3']);
    setQueueExcluded(paths, ['LP-6']);
    expect(queueIncludedOf(reload(paths).config)).toEqual([]);
  });

  it('refuses an unknown id, and the check warns about one that a person wrote', () => {
    const paths = seed();
    expect(() => setQueueScope(paths, { excluded: ['LP-2'], included: ['LP-99'] })).toThrow(/LP-99/);
    appendFileSync(paths.configPath, '\nqueue_included: [LP-99]\n');
    const messages = checkBoard(reload(paths)).map((problem) => problem.message);
    expect(messages.some((message) => message.startsWith('queue_included names "LP-99"'))).toBe(true);
  });
});

describe('switching one issue', () => {
  // E > F > S, E > G
  const parents: Record<string, string | null> = { E: null, F: 'E', G: 'E', S: 'F' };
  const parentOf = (id: string) => parents[id];

  it('adds an exception only under an excluded ancestor', () => {
    expect(offerInQueue('F', { excluded: ['E'], included: [] }, parentOf)).toEqual({
      excluded: ['E'],
      included: ['F'],
    });
    expect(offerInQueue('F', { excluded: ['F'], included: [] }, parentOf)).toEqual({ excluded: [], included: [] });
  });

  it('removes the exception instead of adding a second exclusion', () => {
    expect(leaveOutOfQueue('F', { excluded: ['E'], included: ['F'] }, parentOf)).toEqual({
      excluded: ['E'],
      included: [],
    });
  });

  it('clears the entries inside the issue', () => {
    const lists = { excluded: ['E', 'S'], included: ['F'] };
    expect(offerInQueue('E', lists, parentOf)).toEqual({ excluded: [], included: [] });
    expect(leaveOutOfQueue('E', lists, parentOf)).toEqual({ excluded: ['E'], included: [] });
  });
});
