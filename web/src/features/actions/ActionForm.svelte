<script lang="ts">
  import type { ActionInputDto, StatusDto } from '$shared';
  import { ACTION_FOLDERS, ACTION_MATCHES, ACTION_MODES, ANY_FLAG, BUILTIN_DATE_FIELDS, FLAG_REASONS, flagLabel } from '$shared';
  import Button from '$lib/ui/Button.svelte';
  import type { ActionFormState } from './action-form.svelte.js';
  import { ATTRIBUTE_OPERATORS, DATE_OPERATOR_CHOICES, SOURCE_CHOICES } from './action-form.svelte.js';

  /**
   * The form that adds or changes one action. Presentational: it edits an
   * `ActionFormState` and hands the input to `onsave`. The id of an action
   * that exists cannot change, because the run log names the action by its id.
   */
  interface Props {
    form: ActionFormState;
    statuses: StatusDto[];
    /** Every attribute that an issue type of the board declares, with its type. */
    attributes: { name: string; type: string }[];
    busy: boolean;
    onsave: (input: ActionInputDto) => void;
    oncancel: () => void;
    /** The label of the button that calls `oncancel`. */
    cancelLabel?: string;
    /** False hides the button that calls `oncancel`. */
    cancellable?: boolean;
  }

  let {
    form,
    statuses,
    attributes,
    busy,
    onsave,
    oncancel,
    cancelLabel = 'Cancel',
    cancellable = true,
  }: Props = $props();

  const problems = $derived(form.problems);
  const flags = [...FLAG_REASONS, ANY_FLAG];
  const dateFields = $derived([
    ...BUILTIN_DATE_FIELDS,
    ...attributes.filter((attribute) => attribute.type === 'date').map((attribute) => attribute.name),
  ]);
  const noValue = (op: string): boolean => op === 'set' || op === 'empty';
</script>

<div class="form">
  <label>
    <span>Id</span>
    <input
      bind:value={form.id}
      disabled={form.editing !== null}
      placeholder="commit-after-upstream"
      spellcheck="false"
    />
  </label>
  <label>
    <span>Title</span>
    <input bind:value={form.title} placeholder="What the action does" />
  </label>
  <label>
    <span>Mode</span>
    <select bind:value={form.mode}>
      {#each ACTION_MODES as mode (mode)}
        <option value={mode}>{mode === 'manual' ? 'Manual: run by hand or by a hook' : 'Auto: run after each change'}</option>
      {/each}
    </select>
  </label>

  <fieldset>
    <legend>Trigger</legend>
    <label>
      <span>Watch</span>
      <select bind:value={form.source}>
        {#each SOURCE_CHOICES as choice (choice.id)}
          <option value={choice.id}>{choice.label}</option>
        {/each}
      </select>
    </label>
    {#if form.source === 'issues'}
      <label>
        <span>Issues</span>
        <input bind:value={form.sourceIds} placeholder="LP-7, LP-9" spellcheck="false" />
      </label>
    {/if}
    {#if form.source !== 'self' && form.source !== 'parent'}
      <label>
        <span>Match</span>
        <select bind:value={form.match}>
          {#each ACTION_MATCHES as match (match)}
            <option value={match}>{match === 'all' ? 'Every issue' : 'One issue is enough'}</option>
          {/each}
        </select>
      </label>
    {/if}
    <div class="choices">
      <span>Status</span>
      <div class="chips">
        {#each statuses as status (status.id)}
          <button
            type="button"
            class="chip"
            class:on={form.status.includes(status.id)}
            aria-pressed={form.status.includes(status.id)}
            onclick={() => form.toggle('status', status.id)}
          >
            {status.label}
          </button>
        {/each}
      </div>
    </div>
    <div class="choices">
      <span>Flag</span>
      <div class="chips">
        {#each flags as flag (flag)}
          <button
            type="button"
            class="chip"
            class:on={form.flag.includes(flag)}
            aria-pressed={form.flag.includes(flag)}
            onclick={() => form.toggle('flag', flag)}
          >
            {flag === ANY_FLAG ? 'Any flag' : flagLabel(flag)}
          </button>
        {/each}
      </div>
    </div>
    <div class="choices">
      <span>Attributes</span>
      <div class="rows">
        {#each form.attributes as row, index (index)}
          <div class="row">
            <select bind:value={row.name} aria-label="Attribute">
              {#each attributes as attribute (attribute.name)}
                <option value={attribute.name}>{attribute.name}</option>
              {/each}
            </select>
            <select bind:value={row.op} aria-label="Test">
              {#each ATTRIBUTE_OPERATORS as op (op.id)}
                <option value={op.id}>{op.label}</option>
              {/each}
            </select>
            {#if !noValue(row.op)}
              <input bind:value={row.value} placeholder={row.op === 'in' || row.op === 'not_in' ? 'high, critical' : 'value'} />
            {/if}
            <button type="button" class="remove" aria-label="Remove this test" onclick={() => form.removeRow('attributes', index)}>×</button>
          </div>
        {/each}
        {#if attributes.length}
          <button type="button" class="chip" onclick={() => form.addAttribute(attributes[0]!.name)}>+ attribute test</button>
        {:else}
          <small>The board declares no attributes.</small>
        {/if}
      </div>
    </div>
    <div class="choices">
      <span>Dates</span>
      <div class="rows">
        {#each form.dates as row, index (index)}
          <div class="row">
            <select bind:value={row.field} aria-label="Date field">
              {#each dateFields as field (field)}
                <option value={field}>{field}</option>
              {/each}
            </select>
            <select bind:value={row.op} aria-label="Test">
              {#each DATE_OPERATOR_CHOICES as op (op.id)}
                <option value={op.id}>{op.label}</option>
              {/each}
            </select>
            <input bind:value={row.value} placeholder="today+2" spellcheck="false" />
            <button type="button" class="remove" aria-label="Remove this test" onclick={() => form.removeRow('dates', index)}>×</button>
          </div>
        {/each}
        <button type="button" class="chip" onclick={() => form.addDate(dateFields[0]!)}>+ date test</button>
        <small>A date is YYYY-MM-DD, today, today+N or today-N. A date test is read when the actions run.</small>
      </div>
    </div>
    <p class="sentence">Fires once, {form.sentence}.</p>
  </fieldset>

  <fieldset>
    <legend>Action</legend>
    <label class="stacked">
      <span>Command</span>
      <textarea
        bind:value={form.run}
        rows="2"
        class="mono"
        placeholder={'git commit -am "Finish $LPM_ACTION_ISSUE"'}
        spellcheck="false"
      ></textarea>
    </label>
    <label class="stacked">
      <span>Prompt <small>(instructions for the agent or the person)</small></span>
      <textarea bind:value={form.prompt} rows="3" placeholder="Update the changelog for the finished story."></textarea>
    </label>
    {#if form.run.trim()}
      <label>
        <span>Run in</span>
        <select bind:value={form.runIn}>
          {#each ACTION_FOLDERS as folder (folder)}
            <option value={folder}>
              {folder === 'project' ? 'Project folder of the board' : 'Workspace: the folder of the work'}
            </option>
          {/each}
        </select>
      </label>
      <label>
        <span>Timeout (s)</span>
        <input type="number" min="1" bind:value={form.timeout} />
      </label>
    {/if}
    <small>An action needs a command, a prompt, or both.</small>
  </fieldset>

  {#if problems.length}
    <ul class="problems">
      {#each problems as problem (problem)}
        <li>{problem}</li>
      {/each}
    </ul>
  {/if}

  <div class="buttons">
    {#if cancellable}
      <Button size="sm" onclick={oncancel}>{cancelLabel}</Button>
    {/if}
    <Button size="sm" variant="primary" disabled={busy || problems.length > 0} onclick={() => onsave(form.toInput())}>
      {form.editing ? 'Save action' : 'Add action'}
    </Button>
  </div>
</div>

<style>
  .form {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    padding: var(--space-2);
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--surface-1);
  }

  label {
    display: grid;
    grid-template-columns: 5.5rem 1fr;
    align-items: center;
    gap: var(--space-2);
    font-size: var(--text-sm);
  }

  label.stacked {
    grid-template-columns: 1fr;
    gap: var(--space-1);
  }

  label > span,
  .choices > span {
    color: var(--ink-muted);
    font-size: var(--text-xs);
  }

  small {
    color: var(--ink-faint);
  }

  input,
  select,
  textarea {
    width: 100%;
    box-sizing: border-box;
    padding: 0.25rem 0.4rem;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--surface-0);
    font: inherit;
    font-size: var(--text-sm);
    color: var(--ink);
  }

  textarea {
    resize: vertical;
  }

  .mono {
    font-family: var(--font-mono);
    font-size: var(--text-xs);
  }

  fieldset {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    margin: 0;
    padding: var(--space-2);
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
  }

  legend {
    padding: 0 var(--space-1);
    color: var(--ink-muted);
    font-size: var(--text-xs);
    text-transform: uppercase;
    letter-spacing: 0.04em;
  }

  .choices {
    display: grid;
    grid-template-columns: 5.5rem 1fr;
    align-items: start;
    gap: var(--space-2);
  }

  .chips {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-1);
  }

  .chip {
    padding: 0.05rem 0.45rem;
    border: 1px solid var(--border);
    border-radius: 999px;
    background: var(--surface-0);
    color: var(--ink-muted);
    font-size: var(--text-xs);
  }

  .chip.on {
    border-color: var(--accent);
    background: var(--accent-soft);
    color: var(--ink);
  }

  .rows {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: var(--space-1);
  }

  .row {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) minmax(0, 1fr) auto;
    gap: var(--space-1);
    width: 100%;
  }

  .remove {
    border: none;
    background: none;
    color: var(--ink-faint);
  }

  .sentence {
    margin: 0;
    color: var(--ink-muted);
    font-size: var(--text-xs);
    font-style: italic;
  }

  .problems {
    margin: 0;
    padding-left: var(--space-4);
    color: var(--danger);
    font-size: var(--text-xs);
  }

  .buttons {
    display: flex;
    justify-content: flex-end;
    gap: var(--space-2);
  }
</style>
