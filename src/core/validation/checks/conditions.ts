import { isGatedIssue, unverifiedIssues } from '../../board/conditions.js';
import type { LoadedBoard } from '../../board/load.js';
import { reviewWaitStatusId, reviewWorkStatusId, terminalStatusId } from '../../config/lookup.js';
import type { Problem } from '../../model/types.js';
import { readIssueConditions } from '../../operations/conditions.js';
import { conditionsFilePath } from '../../storage/conditions.js';
import { displayPath } from '../../storage/paths.js';
import { at } from '../shared.js';

/**
 * The completion conditions of each issue. It runs none of them.
 *
 * - A file or an entry that cannot be read. Only the author knows what it was
 *   meant to say, so `--fix` leaves it.
 * - An issue in the end state without a record (unverified). `lpm check --fix`
 *   runs its conditions after the other repairs.
 * - A record on an issue that is not in the end state, for example after a hand
 *   edit of the status. The next close would count without a check, so `--fix`
 *   deletes the record.
 * - A parent with conditions on a board without review statuses. It never gets
 *   to its review.
 * @see docs/conditions.md
 */
export function checkCompletionConditions(board: LoadedBoard, problems: Problem[]): void {
  if (!board.conditions.size) return;
  const end = terminalStatusId(board.config);
  const canWait = reviewWaitStatusId(board.config) !== null && reviewWorkStatusId(board.config) !== null;
  const parents = new Set(board.issues.map((issue) => issue.parentId));

  for (const issue of board.issues) {
    const state = board.conditions.get(issue.id);
    if (!state) continue;
    const where = displayPath(board.paths, conditionsFilePath(issue.dir));
    const warn = (message: string, fixable = false): void => {
      problems.push({ level: 'warn', path: where, message: `${issue.id}: ${message}`, fixable });
    };
    const held = readIssueConditions(board, issue);
    for (const problem of held?.problems ?? []) warn(problem);
    for (const condition of held?.conditions ?? []) {
      for (const problem of condition.problems) warn(`condition "${condition.id}": ${problem}`);
    }
    if (state.hasRecord && issue.status !== end) {
      warn(`has a record that its conditions passed, but its status is "${issue.status}"; delete the record`, true);
    }
    if (!canWait && parents.has(issue.id) && isGatedIssue(board, issue.id)) {
      warn('has conditions and issues inside it, but the board has no review statuses; run `lpm board update`');
    }
  }

  for (const issue of unverifiedIssues(board)) {
    problems.push({
      level: 'warn',
      path: at(board, issue),
      message: `is "${issue.status}" but its conditions did not pass, so it counts as open; run them`,
      fixable: true,
    });
  }
}
