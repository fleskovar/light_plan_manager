import { appendFileSync, readFileSync } from 'node:fs';
import { afterAll, describe, expect, it } from 'vitest';
import type { BoardPaths } from '../src/core/index.js';
import {
  boardTemplateText,
  createIssue,
  findIssue,
  isExcludedFromQueue,
  nextTasks,
  parseConfigText,
  queueExcludedOf,
  setQueueExcluded,
  simulateQueue,
} from '../src/core/index.js';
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
