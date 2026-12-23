import type { BoardPaths } from '../../core/index.js';
import { pullInBackground } from '../git.js';
import { readBoardShared, snapshotPayload } from '../board-cache.js';
import { sendJsonText, sendNotModified } from '../http/respond.js';
import type { Router } from '../http/router.js';

/**
 * Reading the board. There is exactly one endpoint because there is exactly one
 * thing the app wants: everything, as it stands on disk right now. Boards are
 * small enough that paging them would cost more than it saves.
 *
 * The answer carries an `ETag`. A client that sends the tag back in
 * `If-None-Match` gets 304 without a body while the board is unchanged, so a
 * poll costs the browser nothing on a quiet board.
 */
export function boardRoutes(router: Router, paths: BoardPaths): void {
  router.get('/api/board', async ({ req, res }) => {
    const board = await readBoardShared(paths);
    // The app polls this, which makes it the place to keep a board shared
    // through git in step: a fetch starts in the background, and what it
    // brings is in the next poll's answer.
    pullInBackground(paths, board.config);
    const { text, etag } = snapshotPayload(board);
    if (req.headers['if-none-match'] === etag) return sendNotModified(res, etag);
    sendJsonText(res, 200, text, etag);
  });
}
