import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { BoardError, answerQuestion, currentUser, findIssue, requireQuestionSet } from '../../core/index.js';
import type { Issue, LoadedBoard } from '../../core/index.js';
import type { Question, QuestionSet } from '../../shared/index.js';
import { isAnswered, parseQuestionSet, questionSetProblems } from '../../shared/index.js';
import { requireBoard } from '../context.js';
import { bold, cyan, dim, green, out, yellow } from '../ui.js';

export const help = `List and answer the questions of a consultation.

Usage
  lpm questions <id> [--json]
  lpm questions answer <id> <n> [--choice <letter>] [--comment <text> | --file <path>]
  lpm questions answer <id> <n> --clear

A consultation is an issue whose type sets "questions: true" in
.lpm/config.yml, for example the type "consultation" of the Scrum template.
Its body asks numbered questions ("## Q1. ..."). Each question has the parts
"Why it matters", "What must be answered", "How to collect the answer",
"Known unknowns", "Options" (one "#### A. ..." heading for each option, with
"- Pro:" and "- Con:" lines), "Recommendation" and "Answer".

"lpm questions <id>" prints each question, its options, the recommended option
and the answer. With --json it prints the parsed questions as JSON.

"lpm questions answer" writes the section "Answer" of question <n>. It changes
no other line of the body. An option that you do not give keeps its current
value. The line "Answered by:" records the current user of this checkout and
the date.

Options of "answer"
      --choice <letter>  The chosen option, for example B
      --no-choice        Remove the chosen option and keep the comment
  -m, --comment <text>   The comment: the answer in your own words
  -f, --file <path>      Read the comment from a file ("-" for stdin)
      --clear            Remove the choice and the comment
      --by <name>        Override the name in "Answered by:"

Examples
  lpm questions LP-41
  lpm questions answer LP-41 1 --choice A --comment "Use the table. See LP-38."
  lpm questions answer LP-41 2 --file ./answer.md
  lpm questions answer LP-41 2 --clear`;

const SUBCOMMANDS = new Set(['list', 'answer']);

export function run(args: string[]): number {
  const [first, ...rest] = args;
  if (first === 'answer') return answer(rest);
  return list(first === 'list' ? rest : args);
}

function requireConsultation(board: LoadedBoard, id: string | undefined, usage: string): Issue {
  if (!id || SUBCOMMANDS.has(id)) throw new BoardError('Missing id', [`Usage: ${usage}`]);
  const issue = findIssue(board, id);
  if (!issue) throw new BoardError(`No issue with id "${id}"`);
  return issue;
}

function list(args: string[]): number {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { json: { type: 'boolean' } },
  });
  const board = requireBoard();
  const issue = requireConsultation(board, positionals[0], 'lpm questions <id>');
  const set = requireQuestionSet(board, issue);

  if (values.json) {
    out(JSON.stringify({ id: issue.id, title: issue.title, questions: set.questions }, null, 2));
    return 0;
  }
  printSet(issue, set);
  return 0;
}

function printSet(issue: Issue, set: QuestionSet): void {
  const answered = set.questions.filter(isAnswered).length;
  out(`${bold(issue.id)}  ${issue.title}`);
  const total = set.questions.length;
  out(dim(`  ${answered} of ${total} ${total === 1 ? 'question' : 'questions'} answered`));
  for (const question of set.questions) {
    out();
    printQuestion(question);
  }
  const problems = questionSetProblems(set);
  if (problems.length) {
    out();
    for (const problem of problems) out(yellow(`  warning: ${problem}`));
  }
}

function printQuestion(question: Question): void {
  out(`${cyan(`Q${question.number}.`)} ${question.title}`);
  for (const option of question.options) {
    const mark = option.key === question.recommended ? green(' (recommended)') : '';
    out(`    ${option.key}. ${option.title}${mark}`);
  }
  const answer = question.answer;
  if (!answer || !isAnswered(question)) {
    out(dim('    Answer: none yet'));
    return;
  }
  const option = question.options.find((candidate) => candidate.key === answer.choice);
  const choice = answer.choice ? `${answer.choice}${option ? `. ${option.title}` : ''}` : 'no option';
  out(`    ${green('Answer:')} ${choice}${answer.by ? dim(` (${answer.by})`) : ''}`);
  for (const line of answer.comment ? answer.comment.split('\n') : []) out(`      ${line}`);
}

function readComment(comment: string | undefined, file: string | undefined): string | undefined {
  if (file === undefined) return comment;
  if (comment !== undefined) {
    throw new BoardError('Give the comment once', ['Use --comment or --file, not both.']);
  }
  try {
    return readFileSync(file === '-' ? 0 : file, 'utf8');
  } catch (error) {
    throw new BoardError(`Could not read ${file}`, [(error as Error).message]);
  }
}

/** Today's date in the local time zone, as `YYYY-MM-DD`, the same as the web app writes. */
function localToday(): string {
  const now = new Date();
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** "Ana Ruiz (RS-1), 2026-11-27": the current user of this checkout and today's date. */
function answeredBy(board: LoadedBoard, override: string | undefined): string | null {
  const today = localToday();
  if (override !== undefined) return override.trim() ? `${override.trim()}, ${today}` : null;
  const user = currentUser(board);
  if (user?.resource) return `${user.resource.title} (${user.resource.id}), ${today}`;
  return user?.ref ? `${user.ref}, ${today}` : today;
}

function answer(args: string[]): number {
  const usage = 'lpm questions answer <id> <n> --choice <letter> --comment "..."';
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      choice: { type: 'string' },
      'no-choice': { type: 'boolean' },
      comment: { type: 'string', short: 'm' },
      file: { type: 'string', short: 'f' },
      clear: { type: 'boolean' },
      by: { type: 'string' },
    },
  });
  const board = requireBoard();
  const issue = requireConsultation(board, positionals[0], usage);
  const number = Number(String(positionals[1] ?? '').replace(/^q/i, ''));
  if (!Number.isInteger(number) || number < 1) {
    throw new BoardError(`Invalid question number "${positionals[1] ?? ''}"`, [`Usage: ${usage}`]);
  }
  if (values.choice !== undefined && values['no-choice']) {
    throw new BoardError('Give --choice or --no-choice, not both');
  }

  const comment = readComment(values.comment, values.file);
  if (values.clear && (values.choice !== undefined || comment !== undefined)) {
    throw new BoardError('--clear removes the answer', ['Do not combine it with --choice, --comment or --file.']);
  }
  const choice = values.clear || values['no-choice'] ? null : values.choice;
  if (!values.clear && choice === undefined && comment === undefined) {
    throw new BoardError('Nothing to answer', ['Pass --choice, --comment, --file or --clear.']);
  }

  const result = answerQuestion(board, issue, {
    number,
    choice,
    comment: values.clear ? '' : comment,
    by: answeredBy(board, values.by),
  });
  const question = parseQuestionSet(result.node.body).questions.find((candidate) => candidate.number === number);
  out(`${green(values.clear ? 'Cleared' : 'Answered')} Q${number} of ${bold(issue.id)}  ${issue.title}`);
  if (question) printQuestion(question);
  return 0;
}
