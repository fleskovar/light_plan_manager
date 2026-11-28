import { flushSync } from 'svelte';
import { afterEach, describe, expect, it } from 'vitest';
import { parseQuestionSet } from '$shared';
import { AnswerDrafts, answeredBy, localDate } from '$features/questions/answer-drafts.svelte.js';

/**
 * `AnswerDrafts` runs an effect, so each test creates it inside `$effect.root`
 * and calls `flushSync` to run the effects. `selected.id` stands for the id of
 * the issue that the issue window or the side panel shows.
 */
let cleanup: (() => void) | null = null;

afterEach(() => {
  cleanup?.();
  cleanup = null;
});

const BODY = [
  '## Q1. Which store?',
  '',
  '### Options',
  '',
  '#### A. Table',
  '',
  '#### B. Stream',
  '',
  '### Answer',
  '',
  '- Choice: A. Table',
  '- Answered by: Ana Ruiz (RS-1), 2026-11-20',
  '',
  'Use the table.',
  '',
  '## Q2. How many days?',
  '',
].join('\n');

function setup(id = 'LP-1') {
  const selected = $state({ id });
  let drafts!: AnswerDrafts;
  cleanup = $effect.root(() => {
    drafts = new AnswerDrafts(() => selected.id);
  });
  flushSync();
  const [q1, q2] = parseQuestionSet(BODY).questions;
  return { selected, drafts, q1: q1!, q2: q2! };
}

describe('AnswerDrafts', () => {
  it('shows the answer of the body until the person changes it', () => {
    const { drafts, q1, q2 } = setup();
    expect(drafts.view(q1)).toEqual({ choice: 'A', comment: 'Use the table.' });
    expect(drafts.view(q2)).toEqual({ choice: null, comment: '' });
    expect(drafts.anyDirty([q1, q2])).toBe(false);
  });

  it('toggles a choice: a second click on the chosen option removes the choice', () => {
    const { drafts, q1 } = setup();
    drafts.toggleChoice(q1, 'B');
    expect(drafts.view(q1).choice).toBe('B');
    expect(drafts.dirty(q1)).toBe(true);
    drafts.toggleChoice(q1, 'B');
    expect(drafts.view(q1).choice).toBeNull();
  });

  it('is not dirty when the draft equals the body again', () => {
    const { drafts, q1 } = setup();
    drafts.setComment(q1, 'Use the table.  ');
    expect(drafts.dirty(q1)).toBe(false);
  });

  it('writes the draft into the body with the name and the date, and drops the draft', () => {
    const { drafts, q2 } = setup();
    drafts.setComment(q2, '30 days.');
    const body = drafts.commit(BODY, q2, 'Ben Ode (RS-2), 2026-11-27');
    expect(body).toBe(`${BODY.trimEnd()}\n\n### Answer\n\n- Answered by: Ben Ode (RS-2), 2026-11-27\n\n30 days.\n`);
    expect(drafts.dirty(q2)).toBe(false);
    expect(drafts.commit(BODY, q2, 'x')).toBeNull();
  });

  it('removes the answer and the name when the person clears the form and saves', () => {
    const { drafts, q1 } = setup();
    drafts.clear(q1);
    const body = drafts.commit(BODY, q1, 'Ben Ode (RS-2), 2026-11-27')!;
    expect(parseQuestionSet(body).questions[0]!.answer).toEqual({ choice: null, by: null, comment: '' });
  });

  it('keeps the drafts when the auto-pull replaces the issue, and drops them for another issue', () => {
    const { selected, drafts, q1 } = setup('LP-1');
    drafts.toggleChoice(q1, 'B');
    selected.id = 'LP-1';
    flushSync();
    expect(drafts.dirty(q1)).toBe(true);

    selected.id = 'LP-2';
    flushSync();
    expect(drafts.dirty(q1)).toBe(false);
  });
});

describe('answeredBy and localDate', () => {
  it('names the current user and the date, or gives the date alone', () => {
    expect(answeredBy({ id: 'RS-1', title: 'Ana Ruiz' }, '2026-11-27')).toBe('Ana Ruiz (RS-1), 2026-11-27');
    expect(answeredBy(null, '2026-11-27')).toBe('2026-11-27');
    expect(localDate(new Date(2026, 0, 5, 23, 59))).toBe('2026-01-05');
  });
});
