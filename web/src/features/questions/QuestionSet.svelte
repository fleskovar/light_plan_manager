<script lang="ts">
  import type { Question } from '$shared';
  import { isAnswered, parseQuestionSet, questionSetProblems } from '$shared';
  import Markdown from '$lib/ui/Markdown.svelte';
  import type { AnswerDrafts } from './answer-drafts.svelte.js';
  import QuestionCard from './QuestionCard.svelte';

  /**
   * The body of a consultation, read as a question set: the text outside the
   * questions as markdown, and one `QuestionCard` for each question.
   *
   * The issue type sets `questions: true` in `.lpm/config.yml`, and
   * `parseQuestionSet` in `src/shared/questions.ts` reads the body. The same
   * function serves `lpm questions` and `lpm check`, so the three show one
   * reading of the body. Above the questions, the view counts the answers and
   * lists the layout problems that `lpm check` also reports.
   */
  interface Props {
    body: string;
    drafts: AnswerDrafts;
    readonly?: boolean;
    busy?: boolean;
    onsave: (question: Question) => void;
  }

  let { body, drafts, readonly = false, busy = false, onsave }: Props = $props();

  const set = $derived(parseQuestionSet(body));
  const answered = $derived(set.questions.filter(isAnswered).length);
  const problems = $derived(questionSetProblems(set));
</script>

<div class="question-set">
  {#if set.questions.length}
    <p class="progress" role="status">
      <span class="bar" aria-hidden="true">
        <span class="fill" style:width="{(answered / set.questions.length) * 100}%"></span>
      </span>
      {answered} of {set.questions.length}
      {set.questions.length === 1 ? 'question' : 'questions'} answered
    </p>
  {/if}

  {#if problems.length}
    <ul class="problems" aria-label="Layout problems">
      {#each problems as problem (problem)}
        <li>{problem}</li>
      {/each}
    </ul>
  {/if}

  {#each set.blocks as block, index (index)}
    {#if block.kind === 'text'}
      <div class="text"><Markdown source={block.text} /></div>
    {:else}
      <QuestionCard question={block.question} {drafts} {readonly} {busy} {onsave} />
    {/if}
  {/each}
</div>

<style>
  .question-set {
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
  }

  .progress {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    margin: 0;
    color: var(--ink-muted);
    font-size: var(--text-sm);
  }

  .bar {
    flex: none;
    width: 6rem;
    height: 0.4rem;
    border-radius: 999px;
    background: var(--surface-3);
    overflow: hidden;
  }

  .fill {
    display: block;
    height: 100%;
    background: var(--tone-done);
  }

  .problems {
    margin: 0;
    padding: var(--space-2) var(--space-3) var(--space-2) var(--space-5);
    border: 1px solid var(--warn);
    border-radius: var(--radius-sm);
    background: color-mix(in srgb, var(--warn) 10%, var(--surface-0));
    font-size: var(--text-sm);
  }
</style>
