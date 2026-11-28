import type { LoadedBoard } from '../../board/load.js';
import { isQuestionsType, isTerminalStatus } from '../../config/lookup.js';
import type { Problem } from '../../model/types.js';
import { displayPath } from '../../storage/paths.js';
import { openQuestions, parseQuestionSet, questionSetProblems } from '../../../shared/questions.js';

/**
 * The question sets in the bodies of consultations: the issues whose type sets
 * `questions: true` in `.lpm/config.yml`.
 *
 * Every finding is a warning, and `--fix` repairs none of them, because only
 * the author knows the missing text. The findings come from two places:
 *
 * - `questionSetProblems` in `src/shared/questions.ts` reports the layout: no
 *   question, a number used twice, a missing part, a recommendation or an
 *   answer that names an option the question does not have. The web app shows
 *   the same sentences.
 * - This pass adds one finding of its own: a consultation in a terminal status
 *   with a question that has no answer.
 */
export function checkQuestions(board: LoadedBoard, problems: Problem[]): void {
  for (const issue of board.issues) {
    if (!isQuestionsType(board.config, issue.type)) continue;
    const where = displayPath(board.paths, issue.file);
    const set = parseQuestionSet(issue.body);
    for (const problem of questionSetProblems(set)) {
      problems.push({ level: 'warn', path: where, message: `${issue.id}: ${problem}` });
    }
    if (!isTerminalStatus(board.config, issue.status)) continue;
    const open = openQuestions(set).map((question) => `Q${question.number}`);
    if (open.length) {
      problems.push({
        level: 'warn',
        path: where,
        message: `${issue.id} is in the finished status "${issue.status}", and ${open.join(', ')} ${open.length === 1 ? 'has' : 'have'} no answer`,
      });
    }
  }
}
