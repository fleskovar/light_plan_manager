import { ANY_FLAG } from '../../../shared/actions.js';
import { boardActions, templateActions } from '../../board/actions.js';
import type { LoadedBoard } from '../../board/load.js';
import { statusIds } from '../../config/lookup.js';
import type { Problem } from '../../model/types.js';
import { isValidFlag } from '../../model/types.js';
import { actionsFilePath } from '../../storage/actions.js';
import { displayPath } from '../../storage/paths.js';
import { conditionProblems } from '../../operations/actions.js';

/**
 * The actions in each `_actions.md`: a file that does not parse, an entry
 * that `parseAction` refuses, an id used twice, and a trigger that names a
 * status, a flag, an attribute, a date field or an issue the board does not
 * have. The actions of registry templates are checked the same way.
 *
 * Every finding is a warning, and `--fix` repairs none of them, because only
 * the author knows what the action was meant to do. The runner does not fire
 * an entry that `parseAction` refuses. An entry whose trigger names an unknown
 * status is valid, and it never fires.
 * @see docs/actions.md
 */
export function checkActions(board: LoadedBoard, problems: Problem[]): void {
  const statuses = statusIds(board.config);
  for (const held of [...boardActions(board), ...templateActions(board)]) {
    const where = displayPath(board.paths, actionsFilePath(held.holder.dir));
    const warn = (message: string): void => {
      problems.push({ level: 'warn', path: where, message: `${held.holder.id}: ${message}` });
    };
    for (const problem of held.problems) warn(problem);
    for (const entry of held.actions) {
      const { action } = entry;
      for (const problem of entry.problems) warn(`action "${action.id}": ${problem}`);
      for (const status of action.when.status) {
        if (!statuses.includes(status)) warn(`action "${action.id}" waits for the unknown status "${status}"`);
      }
      for (const flag of action.when.flag) {
        if (flag !== ANY_FLAG && !isValidFlag(flag)) warn(`action "${action.id}" waits for the unknown flag "${flag}"`);
      }
      for (const id of entry.missing) warn(`action "${action.id}" reads ${id}, which is not an issue of this board`);
      for (const problem of conditionProblems(board.config, action)) warn(`action "${action.id}": ${problem}`);
    }
  }
}
