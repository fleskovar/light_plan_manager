import type { LoadedBoard } from '../board/load.js';
import { isGatedIssue, isUnverified } from '../board/conditions.js';
import { isTerminalStatus } from '../config/lookup.js';
import { BoardError } from '../errors.js';
import type { Issue } from '../model/types.js';

/**
 * Refuse to finish a gated parent while work inside it is open.
 *
 * A reviewer who requests changes adds child issues, and the roll-up moves the
 * parent back to the first active status. Finishing the parent after that
 * would close it over open work, and its dependents would unblock. `finish_task`,
 * `lpm task done` and `lpm queue agent` call this before they close an issue.
 * `lpm move --status` does not, so a planner can still cancel a parent.
 *
 * @see docs/reviews.md
 */
export function assertReviewClosable(board: LoadedBoard, issue: Issue): void {
  if (!isGatedIssue(board, issue.id)) return;
  const open = board.issues.filter(
    (child) => child.parentId === issue.id && (!isTerminalStatus(board.config, child.status) || isUnverified(board, child)),
  );
  if (!open.length) return;
  throw new BoardError(
    `${issue.id} waits for review, and ${open.length} issue(s) inside it are still open: ` +
      open.map((child) => child.id).join(', '),
    [
      'A reviewer closes this issue after every issue inside it is finished.',
      'Finish the open issues first, or use `lpm move --status` to close it anyway.',
    ],
  );
}
