import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { BoardPaths } from '../src/core/index.js';
import { createIssue } from '../src/core/index.js';
import type { RunningServer } from '../src/server/index.js';
import { startBoardServer } from '../src/server/index.js';
import { cleanupBoards, makeBoard, reload } from './helpers.js';

/**
 * `lpm queue exclude` and `lpm queue include` against the built CLI, and the
 * route `PUT /api/queue/excluded` that the queue editor of `lpm ui` calls. The
 * rules are tested in `test/queue-excluded.test.ts`.
 */
const CLI = fileURLToPath(new URL('../dist/cli/index.js', import.meta.url));

afterAll(cleanupBoards);

/** program LP-1 > epic LP-2 > features LP-3 and LP-4 */
function seed(): BoardPaths {
  const paths = makeBoard('scrum', 'LP');
  createIssue(reload(paths), { type: 'program', title: 'Shop' });
  createIssue(reload(paths), { type: 'epic', title: 'Checkout', parentId: 'LP-1' });
  createIssue(reload(paths), { type: 'feature', title: 'Guest flow', parentId: 'LP-2' });
  createIssue(reload(paths), { type: 'feature', title: 'Saved carts', parentId: 'LP-2' });
  return paths;
}

const config = (paths: BoardPaths): string => readFileSync(paths.configPath, 'utf8');

describe('lpm queue exclude and include', () => {
  it('offers one feature of an excluded epic, and takes it back', () => {
    const paths = seed();
    const lpm = (...args: string[]): string => {
      const result = spawnSync(process.execPath, [CLI, ...args], {
        cwd: path.dirname(paths.lpmDir),
        encoding: 'utf8',
        env: { ...process.env, NO_COLOR: '1', LPM_BOARD_PATH: '' },
      });
      expect(result.stderr).toBe('');
      return result.stdout;
    };

    lpm('queue', 'exclude', 'lp-2');
    const included = lpm('queue', 'include', 'lp-3');
    expect(included).toContain('Offered although an ancestor is excluded');
    expect(included).toContain('LP-3');
    expect(config(paths)).toContain('queue_excluded: [LP-2]');
    expect(config(paths)).toContain('queue_included: [LP-3]');

    expect(lpm('queue', 'exclude', 'LP-3')).not.toContain('Offered although');
    expect(config(paths)).toContain('queue_excluded: [LP-2]');
    expect(config(paths)).not.toContain('queue_included');

    expect(lpm('queue', 'include', 'LP-2')).toContain('the queue offers the whole board');
  });
});

describe('PUT /api/queue/excluded', () => {
  let paths: BoardPaths;
  let running: RunningServer;
  beforeAll(async () => {
    paths = seed();
    running = await startBoardServer(paths, { port: 0, serveApp: false });
  });
  afterAll(() => running.server.close());

  const put = (body: unknown): Promise<Response> =>
    fetch(`${running.url}/api/queue/excluded`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });

  it('writes both lists, and keeps the exceptions when the body has none', async () => {
    const both = await put({ ids: ['LP-2'], included: ['LP-3'] });
    expect(await both.json()).toEqual({ queueExcluded: ['LP-2'], queueIncluded: ['LP-3'], changed: true });
    const same = await put({ ids: ['LP-2'] });
    expect(await same.json()).toEqual({ queueExcluded: ['LP-2'], queueIncluded: ['LP-3'], changed: false });
  });

  it('refuses a list that is not a list of ids', async () => {
    expect((await put({ ids: ['LP-2'], included: 'LP-3' })).status).toBe(400);
    expect((await put({ ids: [2] })).status).toBe(400);
  });
});
