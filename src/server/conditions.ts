import type { BoardPaths, VerifyResult } from '../core/index.js';
import { unverifiedIssues, verifyClosed } from '../core/index.js';
import { readBoard } from './board-cache.js';

/**
 * Running completion conditions behind the web app.
 *
 * A check can take minutes, so no request waits for one. A route starts the
 * check after its write and answers at once. The web app polls the board, so
 * the card shows "unverified" until the check ends, and then the result.
 *
 * The checks of one board run one after the other, because they share one
 * workspace. @see docs/conditions.md
 */
const queues = new Map<string, Promise<void>>();

let reporter: ((results: VerifyResult[]) => void) | null = null;
let onFailure: ((error: unknown) => void) | null = null;

/** Where the results go besides the board. `lpm ui` prints them in its terminal. */
export function reportVerified(
  report: ((results: VerifyResult[]) => void) | null,
  failed: ((error: unknown) => void) | null = null,
): void {
  reporter = report;
  onFailure = failed;
}

/**
 * Run the conditions of those of `ids` that are closed without a check. With
 * `revert`, an issue whose conditions fail goes back. A remote pull passes false.
 */
export function verifyInBackground(paths: BoardPaths, ids: readonly string[], revert: boolean): void {
  if (!ids.length) return;
  const wanted = new Set(ids);
  try {
    // Most writes close nothing with conditions. Then no job starts.
    if (!unverifiedIssues(readBoard(paths)).some((issue) => wanted.has(issue.id))) return;
  } catch (error) {
    // The answer of the route is already out.
    onFailure?.(error);
    return;
  }

  const key = paths.lpmDir;
  const next = (queues.get(key) ?? Promise.resolve())
    .then(async () => {
      const results = await verifyClosed(readBoard(paths), ids, { revert });
      if (results.length) reporter?.(results);
    })
    .catch((error: unknown) => onFailure?.(error))
    .finally(() => {
      if (queues.get(key) === next) queues.delete(key);
    });
  queues.set(key, next);
}

/** Resolves when no check of this board runs. For tests. */
export async function settleVerification(paths: BoardPaths): Promise<void> {
  while (queues.has(paths.lpmDir)) await queues.get(paths.lpmDir);
}
