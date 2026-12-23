import { createHash } from 'node:crypto';
import type { BoardPaths, Comment, LoadedBoard } from '../core/index.js';
import { DocumentCache, findNode, listComments, loadBoard, sameStamp, stampOf } from '../core/index.js';
import { toSnapshot } from '../sync/dto.js';

/**
 * The parse cache that `lpm ui` keeps for as long as it runs.
 *
 * The app polls `GET /api/board` every five seconds from every open window,
 * and most other routes load the board too. Without a cache, each request
 * reads and parses the YAML of every document again: about 0.8 s for a board
 * of 600 issues. `DocumentCache` keeps the parsed frontmatter and body of each
 * file, keyed on the file's path, mtime and size, so a request reads only the
 * files that changed since the last one. The cache distrusts a file written in
 * the last two seconds. `src/core/board/load/cache.ts` explains why.
 *
 * A route that only reads loads with `readBoardShared`, so that requests that
 * wait at the same time cause one load. A route that writes loads with
 * `readBoard`, because its load and its write must run in one step. A load
 * through the cache takes the same stamps as one without it, so
 * `requireUnchanged` still refuses a write over a change that the load did not
 * see.
 */
const caches = new Map<string, DocumentCache>();

/** The cache of the board at `paths`. The server serves one board, so this map holds one entry. */
export function documentCache(paths: BoardPaths): DocumentCache {
  let cache = caches.get(paths.lpmDir);
  if (!cache) {
    cache = new DocumentCache();
    caches.set(paths.lpmDir, cache);
  }
  return cache;
}

/** Load the board through the cache of the server. */
export function readBoard(paths: BoardPaths): LoadedBoard {
  return loadBoard(paths, { cache: documentCache(paths) });
}

/** The load that is scheduled and has not started, by `lpmDir`. */
const scheduled = new Map<string, Promise<LoadedBoard>>();
/** The result of the last shared load, by `lpmDir`. `readComments` finds folders in it. */
const latest = new Map<string, LoadedBoard>();

/**
 * Load the board once for every request that waits at this moment.
 *
 * The first caller schedules one load with `setImmediate`. Each caller that
 * arrives before the load starts gets the same promise. The load is
 * synchronous, so it always starts after the request of each caller arrived,
 * and no caller gets a board that is older than its request. A cache with a
 * time limit does not give that guarantee: the CLI and agents write to the disk
 * without this server.
 *
 * Every open window polls. Without this function, each window adds a full load
 * to the queue of the one thread that serves all of them.
 *
 * The callers share the returned board, so a caller must not change it or pass
 * it to an operation that writes.
 */
export function readBoardShared(paths: BoardPaths): Promise<LoadedBoard> {
  const key = paths.lpmDir;
  const waiting = scheduled.get(key);
  if (waiting) return waiting;
  const load = new Promise<LoadedBoard>((resolve, reject) => {
    setImmediate(() => {
      // From here on, a new request needs a load of its own.
      scheduled.delete(key);
      try {
        const board = readBoard(paths);
        latest.set(key, board);
        resolve(board);
      } catch (error) {
        latest.delete(key);
        reject(error as Error);
      }
    });
  });
  scheduled.set(key, load);
  return load;
}

/** The answer of `GET /api/board`: the JSON text of the snapshot, and its entity tag. */
export interface SnapshotPayload {
  text: string;
  etag: string;
}

const payloads = new WeakMap<LoadedBoard, SnapshotPayload>();

/**
 * The snapshot of a shared board as JSON text. Each board is mapped once.
 *
 * The tag is a hash of the text without `readAt`, which changes on each read.
 * The snapshot also depends on each `_actions.md`, on `.lpm/local.json` and on
 * the date of today, so a tag made from the times of the documents would miss
 * changes. The hash includes the local date, because the browser draws the
 * running periods from it: a window that stays open past midnight then gets the
 * board once more.
 */
export function snapshotPayload(board: LoadedBoard): SnapshotPayload {
  let payload = payloads.get(board);
  if (!payload) {
    const { readAt, ...content } = toSnapshot(board);
    const text = JSON.stringify(content);
    payload = {
      text: `${text.slice(0, -1)},"readAt":${JSON.stringify(readAt)}}`,
      etag: `"${createHash('sha1').update(new Date().toDateString()).update(text).digest('base64url')}"`,
    };
    payloads.set(board, payload);
  }
  return payload;
}

/**
 * The comments of the document `id`.
 *
 * An open ticket asks for its comments after each poll. The comments are in a
 * file of their own, so the request needs only the folder of the document. When
 * the last shared load knows the document, and the file of the document has not
 * changed since then, the folder is still correct and no load is necessary. A
 * document that moved has no file at the old path, so it causes a load.
 */
export async function readComments(paths: BoardPaths, id: string): Promise<Comment[]> {
  const known = latest.get(paths.lpmDir);
  const node = known ? findNode(known, id) : null;
  if (known && node) {
    const before = known.stamps.get(node.file);
    const now = stampOf(node.file);
    if (before && now && sameStamp(before, now)) return listComments(known, id);
  }
  return listComments(await readBoardShared(paths), id);
}
