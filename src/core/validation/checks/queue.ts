import type { LoadedBoard } from '../../board/load.js';
import { queueExcludedOf, queueIncludedOf } from '../../config/lookup.js';
import type { Problem } from '../../model/types.js';
import { displayPath } from '../../storage/paths.js';

/**
 * Ids in the keys `queue_excluded` and `queue_included` that name no issue on
 * the board.
 *
 * A warning and not an error: the queue ignores an id that names nothing, so
 * the board still works. The id is usually left over from a deleted issue.
 * `lpm queue include <id>` removes it from both keys. @see operations/queue-excluded.ts
 */
export function checkQueueExcluded(board: LoadedBoard, problems: Problem[]): void {
  const keys = [
    ['queue_excluded', queueExcludedOf(board.config)],
    ['queue_included', queueIncludedOf(board.config)],
  ] as const;
  for (const [key, ids] of keys) {
    for (const id of ids) {
      if (board.byId.has(id)) continue;
      problems.push({
        level: 'warn',
        path: displayPath(board.paths, board.paths.configPath),
        message: `${key} names "${id}", which is not an issue on this board; remove it with \`lpm queue include ${id}\``,
      });
    }
  }
}
