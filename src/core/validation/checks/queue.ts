import type { LoadedBoard } from '../../board/load.js';
import { queueExcludedOf } from '../../config/lookup.js';
import type { Problem } from '../../model/types.js';
import { displayPath } from '../../storage/paths.js';

/**
 * Ids in the key `queue_excluded` that name no issue on the board.
 *
 * A warning and not an error: the queue ignores an id that names nothing, so
 * the board still works. The id is usually left over from a deleted issue.
 * `lpm queue include <id>` removes it. @see operations/queue-excluded.ts
 */
export function checkQueueExcluded(board: LoadedBoard, problems: Problem[]): void {
  for (const id of queueExcludedOf(board.config)) {
    if (board.byId.has(id)) continue;
    problems.push({
      level: 'warn',
      path: displayPath(board.paths, board.paths.configPath),
      message: `queue_excluded names "${id}", which is not an issue on this board; remove it with \`lpm queue include ${id}\``,
    });
  }
}
