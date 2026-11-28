import { untrack } from 'svelte';
import type { Question } from '$shared';
import { withAnswer } from '$shared';

/** The values of the answer form for one question. */
export interface AnswerDraft {
  /** The key of the chosen option, or null. */
  choice: string | null;
  comment: string;
}

/** The answer that the body holds for `question`, as form values. */
export function answerOf(question: Question): AnswerDraft {
  return { choice: question.answer?.choice ?? null, comment: question.answer?.comment ?? '' };
}

/**
 * The text of the line "Answered by:": "Ana Ruiz (RS-1), 2026-11-27". Without a
 * current user, the line holds the date only.
 */
export function answeredBy(user: { id: string; title: string } | null, today: string): string {
  return user ? `${user.title} (${user.id}), ${today}` : today;
}

/** The date of `now` in the local time zone, as `YYYY-MM-DD`. */
export function localDate(now: Date): string {
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

function same(a: AnswerDraft, b: AnswerDraft): boolean {
  return a.choice === b.choice && a.comment.trim() === b.comment.trim();
}

/**
 * The answers that a person changed in the question view and did not save
 * yet, one for each question number.
 *
 * A question without a draft shows the answer that the body holds. So when a
 * pull brings an answer that somebody else wrote, the view shows it, unless
 * this person is editing that question.
 *
 * The drafts are dropped when the issue changes. The constructor takes a
 * function that returns the id, for the reason that `FlagForm` gives: the
 * auto-pull replaces each node object every 5 seconds, and only a `$derived`
 * string stays the same across that replacement. Create the object during
 * component setup or inside `$effect.root`, because the constructor registers
 * an effect.
 */
export class AnswerDrafts {
  #drafts = $state<Record<number, AnswerDraft>>({});

  constructor(issueId: () => string) {
    const id = $derived(issueId());
    $effect(() => {
      void id;
      untrack(() => (this.#drafts = {}));
    });
  }

  /** The values that the form shows for `question`. */
  view(question: Question): AnswerDraft {
    return this.#drafts[question.number] ?? answerOf(question);
  }

  /** Choose `key`. Choosing the option that is already chosen removes the choice. */
  toggleChoice(question: Question, key: string): void {
    const current = this.view(question);
    this.#drafts[question.number] = { ...current, choice: current.choice === key ? null : key };
  }

  setComment(question: Question, comment: string): void {
    this.#drafts[question.number] = { ...this.view(question), comment };
  }

  /** Empty the form of `question`. The body keeps its answer until the person saves. */
  clear(question: Question): void {
    this.#drafts[question.number] = { choice: null, comment: '' };
  }

  /** True when the form of `question` holds values that differ from the body. */
  dirty(question: Question): boolean {
    const draft = this.#drafts[question.number];
    return draft !== undefined && !same(draft, answerOf(question));
  }

  /** True when the form of any of `questions` differs from the body. */
  anyDirty(questions: Question[]): boolean {
    return questions.some((question) => this.dirty(question));
  }

  discard(question: Question): void {
    delete this.#drafts[question.number];
  }

  /**
   * The body with the draft of `question` written into its section "Answer",
   * or null when the draft holds no change. The draft is dropped, so the view
   * shows the answer of the new body.
   */
  commit(body: string, question: Question, by: string): string | null {
    if (!this.dirty(question)) return null;
    const draft = this.#drafts[question.number]!;
    const answered = draft.choice !== null || draft.comment.trim() !== '';
    const next = withAnswer(body, question.number, {
      choice: draft.choice,
      comment: draft.comment,
      by: answered ? by : null,
    });
    this.discard(question);
    return next;
  }
}
