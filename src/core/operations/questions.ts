import type { LoadedBoard } from '../board/load.js';
import { isQuestionsType } from '../config/lookup.js';
import { BoardError } from '../errors.js';
import type { Issue } from '../model/types.js';
import type { Question, QuestionSet } from '../../shared/questions.js';
import { parseQuestionSet, withAnswer } from '../../shared/questions.js';
import { boardWrite } from './shared.js';
import type { UpdateResult } from './update.js';
import { updateNode } from './update.js';

/**
 * The answer to one question of a consultation. A field that is `undefined`
 * keeps the value that the body holds. `choice: null` removes the choice, and
 * `comment: ''` removes the comment.
 */
export interface AnswerQuestionInput {
  /** The number of the question: 2 for "## Q2. …". */
  number: number;
  /** The letter of the chosen option, in any case. */
  choice?: string | null;
  comment?: string;
  /** The name and the date that the line "Answered by:" records. */
  by?: string | null;
}

/**
 * The question set of `issue`. Fails when the type of the issue does not set
 * `questions: true` in `.lpm/config.yml`, because only that flag says that the
 * body holds questions in the layout of `src/shared/questions.ts`.
 */
export function requireQuestionSet(board: LoadedBoard, issue: Issue): QuestionSet {
  if (!isQuestionsType(board.config, issue.type)) {
    const flagged = Object.entries(board.config.issue_types)
      .filter(([, def]) => def.questions === true)
      .map(([name]) => name);
    throw new BoardError(`${issue.id} is a ${issue.type}, and that type holds no questions`, [
      flagged.length
        ? `Questions belong to an issue of the type ${flagged.join(' or ')}.`
        : 'No issue type on this board sets "questions: true" in .lpm/config.yml.',
    ]);
  }
  return parseQuestionSet(issue.body);
}

function requireQuestion(issue: Issue, set: QuestionSet, number: number): Question {
  const question = set.questions.find((candidate) => candidate.number === number);
  if (question) return question;
  const numbers = set.questions.map((candidate) => `Q${candidate.number}`);
  throw new BoardError(`${issue.id} has no question Q${number}`, [
    numbers.length ? `The questions are ${numbers.join(', ')}.` : 'The body holds no question.',
  ]);
}

function requireChoice(issue: Issue, question: Question, choice: string): string {
  const key = choice.trim().toUpperCase();
  if (question.options.some((option) => option.key === key)) return key;
  const keys = question.options.map((option) => option.key);
  throw new BoardError(`Q${question.number} of ${issue.id} has no option "${choice}"`, [
    keys.length
      ? `The options are ${keys.join(', ')}.`
      : 'This question has no options. Answer it with a comment only.',
  ]);
}

/**
 * Write the answer to one question into the body of a consultation. Only the
 * section "Answer" of that question changes. The function checks the number
 * and the choice before it writes, and writes with `updateNode`, so the write
 * takes the board lock and keeps the activity section.
 */
export function answerQuestion(
  board: LoadedBoard,
  issue: Issue,
  input: AnswerQuestionInput,
): UpdateResult {
  return boardWrite(board, `answer Q${input.number} of ${issue.id}`, () => {
    const set = requireQuestionSet(board, issue);
    const question = requireQuestion(issue, set, input.number);
    const current = question.answer;
    const choice =
      input.choice === undefined
        ? (current?.choice ?? null)
        : input.choice === null
          ? null
          : requireChoice(issue, question, input.choice);
    const comment = input.comment ?? current?.comment ?? '';
    const answered = choice !== null || comment.trim() !== '';
    const by = answered ? (input.by ?? current?.by ?? null) : null;
    const body = withAnswer(issue.body, input.number, { choice, comment, by });
    return updateNode(board, issue, { body });
  });
}
