<script lang="ts">
  import type { Question } from '$shared';
  import { QUESTION_PART_HEADINGS, isAnswered } from '$shared';
  import Button from '$lib/ui/Button.svelte';
  import Markdown from '$lib/ui/Markdown.svelte';
  import { answerOf, type AnswerDrafts } from './answer-drafts.svelte.js';

  /**
   * One question of a consultation: the parts that the author wrote, the
   * options as a group of radio cards, the recommendation, and the answer form.
   *
   * Presentational. `drafts` holds the values of the form, and `onsave` asks the
   * parent to write the draft into the body. With `readonly`, the card shows
   * the answer that the body holds and no form.
   */
  interface Props {
    question: Question;
    drafts: AnswerDrafts;
    readonly?: boolean;
    /** True while a save runs. The buttons are disabled. */
    busy?: boolean;
    onsave: (question: Question) => void;
  }

  let { question, drafts, readonly = false, busy = false, onsave }: Props = $props();

  // A read-only card shows the answer that the body holds, never a draft.
  const draft = $derived(readonly ? answerOf(question) : drafts.view(question));
  const dirty = $derived(!readonly && drafts.dirty(question));
  const answered = $derived(isAnswered(question));
  const chosen = $derived(question.options.find((option) => option.key === draft.choice));
  /** The parts with prose, in the order of the template. */
  const parts = $derived(
    (['why', 'what', 'how', 'unknowns'] as const)
      .filter((part) => question[part])
      .map((part) => ({ heading: QUESTION_PART_HEADINGS[part], text: question[part] }))
      .concat(question.extra),
  );

  function onkeydown(event: KeyboardEvent, key: string): void {
    if (event.key !== ' ' && event.key !== 'Enter') return;
    event.preventDefault();
    drafts.toggleChoice(question, key);
  }
</script>

<details class="question" class:answered open>
  <summary>
    <span class="number">Q{question.number}</span>
    <span class="title">{question.title || 'Untitled question'}</span>
    {#if dirty}
      <span class="state unsaved">Not saved</span>
    {:else if answered}
      <span class="state done">Answered</span>
    {:else}
      <span class="state open">Open</span>
    {/if}
  </summary>

  <div class="content">
    {#if question.intro}
      <Markdown source={question.intro} />
    {/if}

    {#each parts as part (part.heading)}
      <section class="part">
        <h5>{part.heading}</h5>
        <Markdown source={part.text} />
      </section>
    {/each}

    {#if question.options.length || question.optionsNote}
      <section class="part">
        <h5>{QUESTION_PART_HEADINGS.options}</h5>
        {#if question.optionsNote}
          <Markdown source={question.optionsNote} />
        {/if}
        <div
          class="options"
          role={readonly ? 'list' : 'radiogroup'}
          aria-label="Options for Q{question.number}"
        >
          {#each question.options as option (option.key)}
            {@const selected = draft.choice === option.key}
            {@const recommended = question.recommended === option.key}
            {#if readonly}
              <div class="option" class:selected class:recommended role="listitem">
                {@render optionBody(option, selected, recommended)}
              </div>
            {:else}
              <div
                class="option interactive"
                class:selected
                class:recommended
                role="radio"
                tabindex="0"
                aria-checked={selected}
                title={selected ? 'Click again to remove the choice' : `Choose option ${option.key}`}
                onclick={() => drafts.toggleChoice(question, option.key)}
                onkeydown={(event) => onkeydown(event, option.key)}
              >
                {@render optionBody(option, selected, recommended)}
              </div>
            {/if}
          {/each}
        </div>
      </section>
    {/if}

    {#if question.recommendation}
      <section class="part recommendation">
        <h5>{QUESTION_PART_HEADINGS.recommendation}</h5>
        <Markdown source={question.recommendation} />
      </section>
    {/if}

    <section class="part answer">
      <h5>{QUESTION_PART_HEADINGS.answer}</h5>
      {#if question.answer?.by && !dirty}
        <p class="by">Answered by {question.answer.by}</p>
      {/if}
      {#if readonly}
        {#if answered}
          {#if chosen}
            <p class="choice">Chosen: <strong>{chosen.key}. {chosen.title}</strong></p>
          {/if}
          {#if draft.comment}
            <Markdown source={draft.comment} />
          {/if}
        {:else}
          <p class="hint">No answer yet.</p>
        {/if}
      {:else}
        <p class="choice">
          {#if chosen}
            Chosen: <strong>{chosen.key}. {chosen.title}</strong>
          {:else if question.options.length}
            No option chosen. Click an option to choose it.
          {:else}
            This question has no options. Write the answer in the comment.
          {/if}
        </p>
        <textarea
          rows="4"
          value={draft.comment}
          aria-label="Comment on Q{question.number}"
          placeholder="Your answer in your own words: the reason, a condition, a different option."
          oninput={(event) => drafts.setComment(question, event.currentTarget.value)}
        ></textarea>
        <div class="actions">
          {#if dirty}
            <Button size="sm" variant="ghost" disabled={busy} onclick={() => drafts.discard(question)}>
              Discard
            </Button>
          {:else if answered}
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              title="Empty the form. Save to remove the answer from the issue."
              onclick={() => drafts.clear(question)}
            >
              Clear
            </Button>
          {/if}
          <Button
            size="sm"
            variant="primary"
            disabled={!dirty || busy}
            title="Write this answer into the issue"
            onclick={() => onsave(question)}
          >
            Save answer
          </Button>
        </div>
      {/if}
    </section>
  </div>
</details>

{#snippet optionBody(option: Question['options'][number], selected: boolean, recommended: boolean)}
  <div class="option-head">
    <span class="key" aria-hidden="true">{option.key}</span>
    <span class="option-title">{option.title}</span>
    {#if recommended}<span class="tag recommended-tag">Recommended</span>{/if}
    {#if selected}<span class="tag chosen-tag">Chosen</span>{/if}
  </div>
  {#if option.description}
    <div class="option-description"><Markdown source={option.description} /></div>
  {/if}
  {#if option.pros.length || option.cons.length}
    <div class="pros-cons">
      <ul class="pros" aria-label="Pros">
        {#each option.pros as pro, index (index)}
          <li><span class="sign" aria-hidden="true">+</span><Markdown source={pro} /></li>
        {/each}
      </ul>
      <ul class="cons" aria-label="Cons">
        {#each option.cons as con, index (index)}
          <li><span class="sign" aria-hidden="true">−</span><Markdown source={con} /></li>
        {/each}
      </ul>
    </div>
  {/if}
{/snippet}

<style>
  .question {
    border: 1px solid var(--border);
    border-left: 3px solid var(--tone-todo);
    border-radius: var(--radius-md);
    background: var(--surface-0);
  }

  .question.answered {
    border-left-color: var(--tone-done);
  }

  summary {
    display: flex;
    align-items: baseline;
    gap: var(--space-2);
    padding: var(--space-2) var(--space-3);
    cursor: pointer;
    list-style-position: outside;
  }

  .number {
    font-family: var(--font-mono);
    font-weight: 700;
    color: var(--ink-muted);
  }

  .title {
    flex: 1;
    min-width: 0;
    font-weight: 600;
  }

  .state {
    flex: none;
    padding: 0 0.4rem;
    border-radius: 999px;
    font-size: var(--text-xs);
    font-weight: 600;
  }

  .state.open {
    background: var(--tone-todo-soft);
    color: var(--ink-muted);
  }

  .state.done {
    background: var(--tone-done-soft);
    color: var(--ink);
  }

  .state.unsaved {
    background: color-mix(in srgb, var(--warn) 18%, var(--surface-0));
    color: var(--ink);
  }

  .content {
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
    padding: 0 var(--space-3) var(--space-3);
  }

  h5 {
    margin: 0 0 var(--space-1);
    font-size: var(--text-xs);
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: var(--ink-faint);
  }

  .part :global(.prose) {
    font-size: var(--text-sm);
  }

  .options {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(15rem, 1fr));
    gap: var(--space-2);
  }

  .option {
    display: flex;
    flex-direction: column;
    gap: var(--space-1);
    padding: var(--space-2) var(--space-3);
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
    background: var(--surface-1);
    font-size: var(--text-sm);
  }

  .option.interactive {
    cursor: pointer;
  }

  .option.interactive:hover {
    border-color: var(--border-strong);
  }

  .option.interactive:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 1px;
  }

  .option.recommended {
    border-style: dashed;
    border-color: var(--accent);
  }

  .option.selected {
    border: 2px solid var(--accent);
    background: var(--accent-soft);
  }

  .option-head {
    display: flex;
    align-items: baseline;
    flex-wrap: wrap;
    gap: var(--space-2);
  }

  .key {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 1.4rem;
    height: 1.4rem;
    border-radius: 50%;
    background: var(--surface-3);
    font-weight: 700;
    font-size: var(--text-xs);
  }

  .selected .key {
    background: var(--accent);
    color: var(--accent-ink);
  }

  .option-title {
    flex: 1;
    min-width: 0;
    font-weight: 600;
  }

  .tag {
    padding: 0 0.35rem;
    border-radius: 999px;
    font-size: var(--text-xs);
    font-weight: 600;
  }

  .recommended-tag {
    background: var(--accent-soft);
    color: var(--ink);
  }

  .chosen-tag {
    background: var(--accent);
    color: var(--accent-ink);
  }

  .option-description :global(.prose),
  .pros-cons :global(.prose) {
    font-size: var(--text-sm);
  }

  .pros-cons {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: var(--space-2);
  }

  .pros-cons ul {
    margin: 0;
    padding: 0;
    list-style: none;
    display: flex;
    flex-direction: column;
    gap: var(--space-1);
  }

  .pros-cons li {
    display: flex;
    gap: var(--space-1);
  }

  .pros-cons li :global(p) {
    margin: 0;
  }

  .sign {
    flex: none;
    width: 1rem;
    font-weight: 700;
    text-align: center;
  }

  .pros .sign {
    color: var(--tone-done);
  }

  .cons .sign {
    color: var(--danger);
  }

  .recommendation {
    padding: var(--space-2) var(--space-3);
    border-radius: var(--radius-md);
    background: var(--accent-soft);
  }

  .answer textarea {
    width: 100%;
    padding: 0.35rem 0.5rem;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--surface-1);
    color: var(--ink);
    font: inherit;
    font-size: var(--text-sm);
    resize: vertical;
  }

  .choice,
  .by,
  .hint {
    margin: 0 0 var(--space-2);
    font-size: var(--text-sm);
  }

  .by,
  .hint {
    color: var(--ink-muted);
  }

  .actions {
    display: flex;
    justify-content: flex-end;
    gap: var(--space-2);
    margin-top: var(--space-2);
  }
</style>
