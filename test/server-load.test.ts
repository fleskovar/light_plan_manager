import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import path from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { BoardPaths } from '../src/core/index.js';
import {
  addComment,
  approveActions,
  createIssue,
  findIssue,
  moveNode,
  saveAction,
  updateNode,
} from '../src/core/index.js';
import { readBoardShared } from '../src/server/board-cache.js';
import { startBoardServer } from '../src/server/index.js';
import type { BoardSnapshot } from '../src/shared/index.js';
import { cleanupBoards, makeBoard, reload } from './helpers.js';

/**
 * What the server does for many windows that poll one board: one load for the
 * requests that wait together, 304 for a board that did not change, and
 * comments without a load. Each write in this file goes to the disk without the
 * server, as a write of the CLI does.
 */
let paths: BoardPaths;
let server: Server;
let base: string;

beforeEach(async () => {
  paths = makeBoard('scrum', 'LP');
  createIssue(reload(paths), { type: 'program', title: 'Payments' });
  createIssue(reload(paths), { type: 'epic', title: 'Checkout', parentId: 'LP-1' });
  createIssue(reload(paths), { type: 'epic', title: 'Refunds', parentId: 'LP-1' });
  createIssue(reload(paths), { type: 'feature', title: 'Guest flow', parentId: 'LP-2' });
  const running = await startBoardServer(paths, { port: 0, serveApp: false });
  server = running.server;
  base = running.url;
});
afterEach(() => void server.close());
afterAll(cleanupBoards);

const board = (etag?: string): Promise<Response> =>
  fetch(`${base}/api/board`, { headers: etag ? { 'if-none-match': etag } : {} });
const tagNow = async (): Promise<string> => {
  const response = await board();
  await response.arrayBuffer();
  return response.headers.get('etag')!;
};
const comments = async (id: string): Promise<string[]> => {
  const response = await fetch(`${base}/api/documents/${id}/comments`);
  return ((await response.json()) as { comments: { body: string }[] }).comments.map((entry) => entry.body);
};

describe('readBoardShared', () => {
  it('gives one load to every caller that waits, and a new load to the next caller', async () => {
    const waiting = [readBoardShared(paths), readBoardShared(paths), readBoardShared(paths)];
    // A write before the load starts is in the answer of every caller.
    createIssue(reload(paths), { type: 'epic', title: 'Late', parentId: 'LP-1' });
    const [first, ...others] = await Promise.all(waiting);
    for (const other of others) expect(other).toBe(first);
    expect(findIssue(first!, 'LP-5')?.title).toBe('Late');
    expect(await readBoardShared(paths)).not.toBe(first);
  });

  it('reports a failed load to every caller, and loads again for the next caller', async () => {
    const config = readFileSync(paths.configPath, 'utf8');
    writeFileSync(paths.configPath, 'statuses: 3\n');
    const results = await Promise.allSettled([readBoardShared(paths), readBoardShared(paths)]);
    expect(results.map((result) => result.status)).toEqual(['rejected', 'rejected']);
    expect((await board()).status).toBe(400);
    writeFileSync(paths.configPath, config);
    expect((await board()).status).toBe(200);
  });
});

describe('GET /api/board with If-None-Match', () => {
  it('answers 304 without a body while the board is unchanged', async () => {
    const etag = await tagNow();
    const again = await board(etag);
    expect(again.status).toBe(304);
    expect(await again.text()).toBe('');
    expect(again.headers.get('etag')).toBe(etag);
  });

  it('sends the whole snapshot, with readAt, when the tag is another one', async () => {
    const snapshot = (await (await board('"other"')).json()) as BoardSnapshot;
    expect(snapshot.issues.map((issue) => issue.id)).toEqual(['LP-1', 'LP-2', 'LP-4', 'LP-3']);
    expect(Date.parse(snapshot.readAt)).not.toBeNaN();
  });

  it('sees a document, an action and an approval that another process wrote, on the next request', async () => {
    let etag = await tagNow();
    const changes: [string, () => void][] = [
      ['document', () => void updateNode(reload(paths), findIssue(reload(paths), 'LP-4')!, { title: 'Guests' })],
      [
        'action',
        () =>
          void saveAction(
            reload(paths),
            'LP-4',
            { id: 'ping', when: { source: 'self', status: [reload(paths).config.default_status] }, run: 'node -v' },
            { as: 'create', approve: false },
          ),
      ],
      ['approval', () => void approveActions(reload(paths), 'LP-4', 'ping')],
    ];
    for (const [what, write] of changes) {
      write();
      const response = await board(etag);
      expect(response.status, what).toBe(200);
      await response.arrayBuffer();
      etag = response.headers.get('etag')!;
    }
    expect((await board(etag)).status).toBe(304);
  });
});

describe('GET /api/documents/:id/comments', () => {
  it('sees a comment that another process added', async () => {
    await tagNow();
    expect(await comments('LP-4')).toEqual([]);
    addComment(reload(paths), 'LP-4', { body: 'First', author: 'a' });
    expect(await comments('LP-4')).toEqual(['First']);
  });

  it('finds the document after it moved', async () => {
    addComment(reload(paths), 'LP-4', { body: 'Kept', author: 'a' });
    await tagNow();
    moveNode(reload(paths), findIssue(reload(paths), 'LP-4')!, { parentId: 'LP-3' });
    expect(await comments('LP-4')).toEqual(['Kept']);

    // The parent folder moved, so the file of the child did not change itself.
    const parent = findIssue(reload(paths), 'LP-3')!;
    renameSync(parent.dir, path.join(path.dirname(parent.dir), 'LP-3-renamed'));
    expect(await comments('LP-4')).toEqual(['Kept']);
  });

  it('answers 400 for a document that is not on the board', async () => {
    await tagNow();
    expect((await fetch(`${base}/api/documents/LP-99/comments`)).status).toBe(400);
  });
});
