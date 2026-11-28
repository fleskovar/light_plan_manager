import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { BoardPaths } from '../src/core/index.js';
import {
  answerQuestion,
  checkBoard,
  createIssue,
  findIssue,
  flagIssue,
  moveNode,
  parseConfigText,
  updateNode,
} from '../src/core/index.js';
import {
  ACTIVITY_MARKER,
  isAnswered,
  openQuestions,
  parseQuestionSet,
  questionSetProblems,
  withAnswer,
} from '../src/shared/index.js';
import { cleanupBoards, makeBoard, reload } from './helpers.js';

afterEach(cleanupBoards);

/** Two complete questions, the layout that the skill `lpm-consultations` teaches. */
const BODY = `## Request

Answer Q1 and Q2 by 2026-12-04. LP-12 waits for the answers.

## Q1. Which store holds the retry queue?

The queue must keep its content when the service restarts.

### Why it matters

LP-12 cannot start before the store is chosen.

### What must be answered

One option: A or B.

### How to collect the answer

Read \`docs/retry.md\`. The benchmark is in A1.

### Known unknowns

- The number of failed events each month. I did not measure it.

### Options

Both options keep the content after a restart.

#### A. PostgreSQL table

One table, written in the transaction of the payment.

- Pro: The queue and the payment write share one transaction.
- Con: The queue is in the database that causes most failures,
  so a failed event waits in memory.

#### B. Redis stream

- **Pro:** 0.3 seconds for 500 events.
- Con: Persistence is off today.

### Recommendation

Option A. One transaction means that an event cannot be applied twice.

### Answer

## Q2. Do we keep the dead-letter table for 30 days?

### Why it matters

The table grows without a limit.

### What must be answered

Yes or no, and the number of days.

### Notes

A section that the reader does not know.
`;

describe('parseQuestionSet', () => {
  it('reads each part of a question', () => {
    const set = parseQuestionSet(BODY);
    expect(set.questions.map((question) => question.number)).toEqual([1, 2]);

    const [q1] = set.questions;
    expect(q1!.title).toBe('Which store holds the retry queue?');
    expect(q1!.intro).toBe('The queue must keep its content when the service restarts.');
    expect(q1!.why).toBe('LP-12 cannot start before the store is chosen.');
    expect(q1!.what).toBe('One option: A or B.');
    expect(q1!.how).toBe('Read `docs/retry.md`. The benchmark is in A1.');
    expect(q1!.unknowns).toBe('- The number of failed events each month. I did not measure it.');
    expect(q1!.optionsNote).toBe('Both options keep the content after a restart.');
    expect(q1!.recommended).toBe('A');
    expect(q1!.answer).toEqual({ choice: null, by: null, comment: '' });
    expect(isAnswered(q1!)).toBe(false);
  });

  it('reads the options with their pros and cons, and joins a continued line', () => {
    const [a, b] = parseQuestionSet(BODY).questions[0]!.options;
    expect(a).toEqual({
      key: 'A',
      title: 'PostgreSQL table',
      description: 'One table, written in the transaction of the payment.',
      pros: ['The queue and the payment write share one transaction.'],
      cons: ['The queue is in the database that causes most failures, so a failed event waits in memory.'],
    });
    expect(b).toMatchObject({ key: 'B', title: 'Redis stream', description: '' });
    expect(b!.pros).toEqual(['0.3 seconds for 500 events.']);
    expect(b!.cons).toEqual(['Persistence is off today.']);
  });

  it('keeps a part with an unknown heading, and a question without an answer section', () => {
    const q2 = parseQuestionSet(BODY).questions[1]!;
    expect(q2.extra).toEqual([{ heading: 'Notes', text: 'A section that the reader does not know.' }]);
    expect(q2.answer).toBeNull();
    expect(q2.options).toEqual([]);
  });

  it('keeps the text outside the questions as text blocks, in order', () => {
    const kinds = parseQuestionSet(BODY).blocks.map((block) => block.kind);
    expect(kinds).toEqual(['text', 'question', 'question']);
    const first = parseQuestionSet(BODY).blocks[0];
    expect(first).toEqual({
      kind: 'text',
      text: '## Request\n\nAnswer Q1 and Q2 by 2026-12-04. LP-12 waits for the answers.',
    });
  });

  it('ignores a heading inside a fenced code block, and stops at the activity section', () => {
    const body = [
      '## Q1. Which command?',
      '',
      '### What must be answered',
      '',
      '```md',
      '## Q9. Not a question',
      '```',
      '',
      ACTIVITY_MARKER,
      '',
      '## Q7. Not a question either',
    ].join('\n');
    const set = parseQuestionSet(body);
    expect(set.questions.map((question) => question.number)).toEqual([1]);
    expect(set.questions[0]!.what).toBe('```md\n## Q9. Not a question\n```');
  });

  it('gives an option without a letter the letter of its position', () => {
    const body = '## Q1. Pick\n\n### Options\n\n#### Keep it\n\n#### Drop it\n';
    expect(parseQuestionSet(body).questions[0]!.options.map((option) => [option.key, option.title])).toEqual([
      ['A', 'Keep it'],
      ['B', 'Drop it'],
    ]);
  });

  it('reads an answer with a choice, a name and a comment', () => {
    const body = '## Q1. Pick\n\n### Answer\n\n- Choice: B. Redis stream\n- Answered by: Ana Ruiz (RS-1), 2026-11-27\n\nUse B.\nTurn persistence on.\n';
    expect(parseQuestionSet(body).questions[0]!.answer).toEqual({
      choice: 'B',
      by: 'Ana Ruiz (RS-1), 2026-11-27',
      comment: 'Use B.\nTurn persistence on.',
    });
  });
});

describe('questionSetProblems', () => {
  it('reports nothing for a complete set', () => {
    const body = BODY.replace('### Notes', '### Options\n\n#### A. Yes\n\n#### B. No\n\n### Recommendation\n\nOption A.\n\n### More');
    expect(questionSetProblems(parseQuestionSet(body))).toEqual([]);
  });

  it('reports a body with no question', () => {
    expect(questionSetProblems(parseQuestionSet('## Request\n\nText.'))).toEqual([
      'The body holds no question. Start each question with a heading "## Q1. <question>".',
    ]);
  });

  it('reports a number used twice, a missing part, a repeated letter and a wrong reference', () => {
    const body = [
      '## Q1. First',
      '### Why it matters',
      'x',
      '### What must be answered',
      'x',
      '### Options',
      '#### A. One',
      '#### A. Again',
      '### Recommendation',
      'Option C. Because.',
      '### Answer',
      '- Choice: D',
      '## Q1. Second',
      '### Why it matters',
      'x',
    ].join('\n');
    expect(questionSetProblems(parseQuestionSet(body))).toEqual([
      'Q1 is the number of 2 questions. Give each question its own number.',
      'Q1 has more than one option A. Give each option its own letter.',
      'The recommendation of Q1 names option C, and Q1 has no option C.',
      'The answer to Q1 chooses option D, and Q1 has no option D.',
      'Q1 has no section "What must be answered".',
    ]);
  });

  it('reports options without a recommendation, and a recommendation that names no option', () => {
    const base = '## Q1. Pick\n\n### Why it matters\n\nx\n\n### What must be answered\n\nx\n\n### Options\n\n#### A. One\n';
    expect(questionSetProblems(parseQuestionSet(base))).toEqual([
      'Q1 has options and no section "Recommendation".',
    ]);
    expect(questionSetProblems(parseQuestionSet(`${base}\n### Recommendation\n\nThe first one.\n`))).toEqual([
      'The recommendation of Q1 names no option. Start it with "Option <letter>."',
    ]);
  });
});

describe('withAnswer', () => {
  it('fills the section "Answer" and changes no other line', () => {
    const next = withAnswer(BODY, 1, { choice: 'A', comment: 'Use the table.', by: 'Ana Ruiz (RS-1), 2026-11-27' });
    const expected = BODY.replace(
      '### Answer\n\n## Q2.',
      '### Answer\n\n- Choice: A. PostgreSQL table\n- Answered by: Ana Ruiz (RS-1), 2026-11-27\n\nUse the table.\n\n## Q2.',
    );
    expect(next).toBe(expected);
    expect(parseQuestionSet(next).questions[0]!.answer).toEqual({
      choice: 'A',
      by: 'Ana Ruiz (RS-1), 2026-11-27',
      comment: 'Use the table.',
    });
  });

  it('replaces an answer that the section already holds', () => {
    const once = withAnswer(BODY, 1, { choice: 'A', comment: 'First.', by: 'Ana' });
    const twice = withAnswer(once, 1, { choice: 'B', comment: 'Second.', by: 'Ben' });
    expect(twice).toBe(withAnswer(BODY, 1, { choice: 'B', comment: 'Second.', by: 'Ben' }));
  });

  it('adds the section at the end of a question that has none', () => {
    const next = withAnswer(BODY, 2, { choice: null, comment: 'Yes, 30 days.' });
    expect(next).toBe(`${BODY.trimEnd()}\n\n### Answer\n\nYes, 30 days.\n`);
  });

  it('adds a blank line before the next heading', () => {
    const body = '## Q1. One\n### Answer\n## Q2. Two\n';
    expect(withAnswer(body, 1, { choice: null, comment: 'Done.' })).toBe(
      '## Q1. One\n### Answer\n\nDone.\n\n## Q2. Two\n',
    );
  });

  it('clears an answer, and keeps the heading', () => {
    const answered = withAnswer(BODY, 1, { choice: 'A', comment: 'Use it.', by: 'Ana' });
    expect(withAnswer(answered, 1, { choice: null, comment: '' })).toBe(BODY);
  });

  it('keeps the activity section and the line endings of the body', () => {
    const body = `## Q1. One\r\n\r\n### Answer\r\n\r\n${ACTIVITY_MARKER}\r\n\r\n## Activity\r\n`;
    expect(withAnswer(body, 1, { choice: null, comment: 'Done.' })).toBe(
      `## Q1. One\r\n\r\n### Answer\r\n\r\nDone.\r\n\r\n${ACTIVITY_MARKER}\r\n\r\n## Activity\r\n`,
    );
  });

  it('fails for a question number that the body does not hold', () => {
    expect(() => withAnswer(BODY, 3, { choice: null, comment: 'x' })).toThrow('The body has no question Q3');
  });
});

/** A board with a consultation LP-4 under a feature, its body set to BODY. */
function consultationBoard(): BoardPaths {
  const paths = makeBoard('scrum', 'LP');
  createIssue(reload(paths), { type: 'program', title: 'Payments' });
  createIssue(reload(paths), { type: 'epic', title: 'Checkout', parentId: 'LP-1' });
  createIssue(reload(paths), { type: 'feature', title: 'Retry', parentId: 'LP-2' });
  createIssue(reload(paths), { type: 'consultation', title: 'Choose the retry store', parentId: 'LP-3' });
  const board = reload(paths);
  updateNode(board, findIssue(board, 'LP-4')!, { body: BODY });
  return paths;
}

describe('the type consultation of the Scrum template', () => {
  it('sets the flag questions, and its body template holds one complete question', () => {
    const paths = makeBoard('scrum', 'LP');
    const board = reload(paths);
    expect(board.config.issue_types.consultation?.questions).toBe(true);
    const set = parseQuestionSet(board.config.issue_types.consultation!.body);
    expect(set.questions).toHaveLength(1);
    expect(set.questions[0]!.options.map((option) => option.key)).toEqual(['A', 'B']);
    expect(questionSetProblems(set)).toEqual([]);
  });

  it('refuses the flag questions on a type that is not an issue type', () => {
    const text = readFileSync(path.join(makeBoard('scrum', 'LP').lpmDir, 'config.yml'), 'utf8');
    const result = parseConfigText(text.replace(/( {4}generic: true)(\r?\n)/, '$1$2    questions: true$2'));
    expect(result.errors).toContain('resource_types.role.questions: only issue types can be questions');
  });
});

describe('answerQuestion', () => {
  it('writes the answer into the body and keeps the activity section', () => {
    const paths = consultationBoard();
    let board = reload(paths);
    flagIssue(board, findIssue(board, 'LP-4')!, { reason: 'help', comment: 'Need Ana.' });
    board = reload(paths);
    answerQuestion(board, findIssue(board, 'LP-4')!, { number: 1, choice: 'a', comment: 'Use A.', by: 'Ana' });

    const body = findIssue(reload(paths), 'LP-4')!.body;
    expect(body).toContain(ACTIVITY_MARKER);
    expect(parseQuestionSet(body).questions[0]!.answer).toEqual({ choice: 'A', by: 'Ana', comment: 'Use A.' });
  });

  it('keeps the comment when only the choice changes, and clears both with null and an empty comment', () => {
    const paths = consultationBoard();
    const stored = findIssue(reload(paths), 'LP-4')!.body;
    answerQuestion(reload(paths), findIssue(reload(paths), 'LP-4')!, { number: 1, choice: 'A', comment: 'Why A.', by: 'Ana' });
    let board = reload(paths);
    answerQuestion(board, findIssue(board, 'LP-4')!, { number: 1, choice: 'B', by: 'Ben' });
    expect(parseQuestionSet(findIssue(reload(paths), 'LP-4')!.body).questions[0]!.answer).toEqual({
      choice: 'B',
      by: 'Ben',
      comment: 'Why A.',
    });

    board = reload(paths);
    answerQuestion(board, findIssue(board, 'LP-4')!, { number: 1, choice: null, comment: '', by: 'Ben' });
    expect(findIssue(reload(paths), 'LP-4')!.body).toBe(stored);
  });

  it('refuses a question number, an option and an issue type that do not exist', () => {
    const paths = consultationBoard();
    const board = reload(paths);
    const issue = findIssue(board, 'LP-4')!;
    expect(() => answerQuestion(board, issue, { number: 5, comment: 'x' })).toThrow('LP-4 has no question Q5');
    expect(() => answerQuestion(board, issue, { number: 1, choice: 'C' })).toThrow('Q1 of LP-4 has no option "C"');
    expect(() => answerQuestion(board, issue, { number: 2, choice: 'A' })).toThrow('Q2 of LP-4 has no option "A"');
    expect(() => answerQuestion(board, findIssue(board, 'LP-3')!, { number: 1, comment: 'x' })).toThrow(
      'LP-3 is a feature, and that type holds no questions',
    );
  });
});

describe('lpm check on a consultation', () => {
  it('warns about a finished consultation with an open question, and about the layout', () => {
    const paths = consultationBoard();
    let board = reload(paths);
    moveNode(board, findIssue(board, 'LP-4')!, { status: 'done' });
    board = reload(paths);
    const messages = checkBoard(board).map((problem) => problem.message);
    expect(messages).toContain('LP-4 is in the finished status "done", and Q1, Q2 have no answer');
    expect(openQuestions(parseQuestionSet(findIssue(board, 'LP-4')!.body))).toHaveLength(2);
    expect(messages.filter((message) => message.startsWith('LP-4:'))).toEqual([]);
  });

  it('reports nothing for a consultation that is still open', () => {
    const board = reload(consultationBoard());
    expect(checkBoard(board).filter((problem) => problem.message.includes('LP-4'))).toEqual([]);
  });
});
