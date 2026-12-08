import type { LoadedBoard } from '../../board/load.js';
import { boardFlagRollups } from '../../board/flag-rollup.js';
import { boardRollups } from '../../board/rollup.js';
import { isReviewStatus, isTerminalStatus } from '../../config/lookup.js';
import { reviewUnits } from '../../board/query.js';
import type { Problem } from '../../model/types.js';
import { at } from '../shared.js';

/**
 * Containers whose status disagrees with the work inside them.
 *
 * `moveNode` keeps the two in step as work is done, so what this finds is a
 * board where that never ran: frontmatter edited by hand, a merge that took one
 * side of a status, or a board written before the roll-up existed. Every one of
 * them is fixable — the children are the evidence, and the parent is the copy.
 *
 * @see src/shared/rollup.ts for the rule.
 */
export function checkRollup(board: LoadedBoard, problems: Problem[]): void {
  for (const rollup of boardRollups(board)) {
    const closing = isTerminalStatus(board.config, rollup.to);
    const waiting = isReviewStatus(board.config, rollup.to);
    const reopening =
      isTerminalStatus(board.config, rollup.from) || isReviewStatus(board.config, rollup.from);
    problems.push({
      level: 'warn',
      path: at(board, rollup.issue),
      message: closing
        ? `is "${rollup.from}" but every issue inside it is finished; roll it up to "${rollup.to}"`
        : waiting
          ? `is "${rollup.from}" but every issue inside it is finished; move it to "${rollup.to}" for review`
          : reopening
            ? `is "${rollup.from}" but has open work inside it; reopen it as "${rollup.to}"`
            : `is "${rollup.from}" but work inside it has started; start it as "${rollup.to}"`,
      fixable: true,
    });
  }
}

/**
 * Containers whose flag disagrees with the stopped work inside them.
 *
 * `flagIssue`, `clearFlag` and `moveNode` keep the two in step as flags are
 * raised and answered, so what this finds is the same set of cases the status
 * roll-up leaves behind: a hand edit, a merge, a board written before this
 * existed — and the two the operations deliberately do not chase, a deleted
 * subtree and an issue reparented out of the container its flag was standing
 * in for. Both need the board reloaded mid-operation, which core operations do
 * not do, so they are left here where one pass repairs them.
 *
 * @see src/shared/flag-rollup.ts for the rule.
 */
export function checkFlagRollup(board: LoadedBoard, problems: Problem[]): void {
  for (const rollup of boardFlagRollups(board)) {
    problems.push({
      level: 'warn',
      path: at(board, rollup.issue),
      message: rollup.to
        ? 'has stopped work inside it but carries no flag; roll it up'
        : 'is flagged for work inside it, but nothing inside it is stopped any more',
      fixable: true,
    });
  }
}

/**
 * Reviews that the queue offers to nobody.
 *
 * The queue offers a review to the assignee of the reviewed parent, as it does
 * for any work. A parent with no assignee reaches only a reader who asks for
 * unassigned work, so the gated work below it never unblocks its dependents.
 *
 * @see docs/reviews.md
 */
export function checkReviews(board: LoadedBoard, problems: Problem[]): void {
  for (const issue of reviewUnits(board)) {
    if (issue.assignee) continue;
    problems.push({
      level: 'warn',
      path: at(board, issue),
      message:
        `waits for review but has no assignee, so the queue offers the review to nobody; ` +
        `assign it to a reviewer or a pool with \`lpm move ${issue.id} --assignee <id>\``,
      fixable: false,
    });
  }
}
