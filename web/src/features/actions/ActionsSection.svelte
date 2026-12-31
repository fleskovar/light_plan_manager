<script lang="ts">
  import { untrack } from 'svelte';
  import type {
    ActionDto,
    ActionInputDto,
    ActionRunDto,
    IssueActionsDto,
    IssueDto,
    StatusDto,
    TemplateDto,
  } from '$shared';
  import { isTempId } from '$shared';
  import { api } from '$lib/api/client.js';
  import Button from '$lib/ui/Button.svelte';
  import Markdown from '$lib/ui/Markdown.svelte';
  import ActionForm from './ActionForm.svelte';
  import { ActionFormState } from './action-form.svelte.js';
  import { STATE_LABELS, asksForFolder, outcomeText } from './model.js';
  import WorkspaceRunDialog from './WorkspaceRunDialog.svelte';
  import { WorkspaceRun } from './workspace-run.svelte.js';

  /**
   * The actions of one issue or template: what each one waits for, whether it fired, and
   * the run log. Every button writes straight through, like a comment, and
   * then calls `onchanged` so that the workspace reads the board again and the
   * card marks follow.
   */
  interface Props {
    /** An issue, or a registry template, whose actions wait for `lpm template apply`. */
    issue: IssueDto | TemplateDto;
    statuses: StatusDto[];
    /** Every attribute that an issue type of the board declares, for the form. */
    attributes: { name: string; type: string }[];
    onerror: (error: unknown) => void;
    onnotice: (message: string, details?: string[]) => void;
    onchanged: () => void;
    onopen: (id: string) => void;
  }

  let { issue, statuses, attributes, onerror, onnotice, onchanged, onopen }: Props = $props();
  /** A template never fires its actions, so it offers no Run button. */
  const firing = $derived(issue.kind === 'issue');

  let data = $state<IssueActionsDto | null>(null);
  let busy = $state(false);
  let showForm = $state(false);
  let showLog = $state(false);
  /** The runs of the last Run press, with their prompts and output. */
  let lastRuns = $state<ActionRunDto[]>([]);
  const form = new ActionFormState();

  const unsaved = $derived(isTempId(issue.id));
  /**
   * A string that changes only when the id or an action state changes. The
   * poll replaces the issue object every few seconds, and a fetch on each new
   * object would reload the section while somebody reads it.
   */
  const key = $derived(`${issue.id}|${issue.actions.map((action) => `${action.id}:${action.state}`).join(',')}`);
  const id = $derived(issue.id);

  $effect(() => {
    void id;
    untrack(() => {
      showForm = false;
      lastRuns = [];
      asking.cancel();
    });
  });

  $effect(() => {
    void key;
    const target = untrack(() => issue.id);
    if (isTempId(target)) {
      data = null;
      return;
    }
    void api
      .issueActions(target)
      .then((result) => {
        if (target === untrack(() => issue.id)) data = result;
      })
      .catch(() => {
        if (target === untrack(() => issue.id)) data = null;
      });
  });

  /** Run one write, show the file as it is now, and return false when the write was refused. */
  async function act(work: () => Promise<IssueActionsDto>, notice?: string): Promise<boolean> {
    if (busy) return false;
    busy = true;
    try {
      data = await work();
      if (notice) onnotice(notice);
      onchanged();
      return true;
    } catch (error) {
      onerror(error);
      return false;
    } finally {
      busy = false;
    }
  }

  function startAdd(): void {
    form.load();
    showForm = true;
  }

  function startEdit(action: ActionDto): void {
    form.load(action);
    showForm = true;
  }

  function save(input: ActionInputDto): void {
    const editing = form.editing;
    void act(
      () => (editing ? api.updateAction(issue.id, { ...input, id: editing }) : api.addAction(issue.id, input)),
      editing ? `Saved action ${editing}` : `Added action ${input.id} to ${issue.id}`,
    ).then((saved) => {
      // A refused save keeps the form open, with what the person typed.
      if (saved) showForm = false;
    });
  }

  /** The Run buttons. An action that runs in the workspace asks for its folder first. */
  const asking = new WorkspaceRun({
    issue: () => issue.id,
    folder: () => api.actionWorkspace(),
    run,
    onerror: (error) => onerror(error),
  });

  async function run(action: ActionDto, force: boolean): Promise<void> {
    if (busy) return;
    busy = true;
    try {
      const result = await api.runAction(issue.id, action.id, force);
      data = result.actions;
      lastRuns = result.runs;
      const outcome = result.runs[0]?.outcome;
      onnotice(outcome ? `${action.id}: ${outcomeText(outcome)}` : `${action.id} is not due`);
      onchanged();
    } catch (error) {
      onerror(error);
    } finally {
      busy = false;
    }
  }

  const when = (iso: string): string => new Date(iso).toLocaleString();
</script>

<section class="actions-section">
  <h4>
    Actions
    {#if data?.actions.length}<span class="count">{data.actions.length}</span>{/if}
  </h4>

  {#if unsaved}
    <p class="hint">Push this issue before adding actions.</p>
  {:else}
    {#each data?.problems ?? [] as problem (problem)}
      <p class="problem">{problem}</p>
    {/each}

    {#if data?.actions.length}
      <ul class="list">
        {#each data.actions as action (action.id)}
          <li class="action state-{action.state}">
            <header>
              <span class="bolt" aria-hidden="true">⚡</span>
              <span class="title">{action.title}</span>
              <span class="mode">{action.mode}</span>
              <span class="state">{STATE_LABELS[action.state]}</span>
            </header>
            <p class="trigger">
              Fires once, {action.trigger}.
              {#if action.sources.length}
                <span class="sources">
                  Reads
                  {#each action.sources as source (source)}
                    <button
                      type="button"
                      class="ref"
                      class:met={action.matched.includes(source)}
                      title={action.matched.includes(source) ? 'Meets the condition' : 'Does not meet the condition yet'}
                      onclick={() => onopen(source)}>{source}</button
                    >
                  {/each}
                </span>
              {:else}
                <span class="sources">No issue to read yet.</span>
              {/if}
            </p>
            {#if action.run}
              <pre class="command" title="Command">{action.run}</pre>
              {#if asksForFolder(action)}
                <p class="trigger">Runs in the workspace, the folder where the work of this issue is.</p>
              {/if}
              {#if !action.approved}
                <p class="warn">Nobody on this checkout approved this command. It does not run until somebody approves it.</p>
              {/if}
            {/if}
            {#if action.prompt}
              <div class="prompt"><Markdown source={action.prompt} placeholder="" /></div>
            {/if}
            {#if action.fired}
              <p class="fired">
                Fired {when(action.fired.at)}{action.fired.by ? ` by ${action.fired.by}` : ''}: {action.fired.result}{action
                  .fired.exitCode !== null
                  ? `, exit ${action.fired.exitCode}`
                  : ''}
              </p>
            {/if}
            {#each action.problems as problem (problem)}
              <p class="problem">{problem}</p>
            {/each}
            <div class="buttons">
              {#if action.state === 'approval' || (action.run && !action.approved)}
                <Button
                  size="sm"
                  variant="primary"
                  disabled={busy}
                  onclick={() => act(() => api.approveAction(issue.id, action.id), `Approved the command of ${action.id}`)}
                >
                  Approve command
                </Button>
              {/if}
              {#if !firing}
                <!-- Nothing to run: the actions fire on the issues that the template creates. -->
              {:else if action.state === 'due'}
                <Button size="sm" variant="primary" disabled={busy} onclick={() => asking.start(action, false)}>Run now</Button>
              {:else if !action.fired && action.approved}
                <Button
                  size="sm"
                  disabled={busy}
                  title="Run it although the trigger does not hold"
                  onclick={() => asking.start(action, true)}
                >
                  Run anyway
                </Button>
              {/if}
              {#if action.fired}
                <Button
                  size="sm"
                  disabled={busy}
                  title="Let the action fire again"
                  onclick={() => act(() => api.resetAction(issue.id, action.id), `Reset ${action.id}`)}
                >
                  Reset
                </Button>
              {/if}
              <Button size="sm" variant="ghost" disabled={busy} onclick={() => startEdit(action)}>Edit</Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                onclick={() => act(() => api.removeAction(issue.id, action.id), `Removed ${action.id}`)}
              >
                Delete
              </Button>
            </div>
          </li>
        {/each}
      </ul>
    {:else if data && !firing}
      <p class="hint">No actions. An action of a template is copied onto each issue that "lpm template apply" creates.</p>
    {:else if data}
      <p class="hint">No actions. An action runs a command or gives a prompt once, when a condition on the board holds.</p>
    {/if}

    {#each lastRuns as entry (entry.action)}
      {#if entry.output || entry.error || entry.prompt}
        <div class="run-result">
          <strong>{entry.action}: {entry.outcome}</strong>
          {#if entry.error}<p class="problem">{entry.error}</p>{/if}
          {#if entry.output}<pre class="output">{entry.output}</pre>{/if}
          {#if entry.prompt && entry.outcome !== 'approval'}
            <div class="prompt"><Markdown source={entry.prompt} placeholder="" /></div>
          {/if}
        </div>
      {/if}
    {/each}

    {#if showForm}
      <ActionForm {form} {statuses} {attributes} {busy} onsave={save} oncancel={() => (showForm = false)} />
    {:else}
      <div class="buttons">
        <Button size="sm" onclick={startAdd}>Add action…</Button>
        {#if data?.log.length}
          <Button size="sm" variant="ghost" onclick={() => (showLog = !showLog)}>
            {showLog ? 'Hide' : 'Show'} run log ({data.log.length})
          </Button>
        {/if}
      </div>
    {/if}

    {#if showLog && data?.log.length}
      <ol class="log">
        {#each [...data.log].reverse() as entry, index (index)}
          <li>
            <header>
              <span class="at">{when(entry.at)}</span>
              <span>{entry.action}</span>
              <span class="result result-{entry.result}">{entry.result}</span>
            </header>
            <Markdown source={entry.text} placeholder="" />
          </li>
        {/each}
      </ol>
    {/if}
  {/if}
</section>

{#if asking.asked}
  <WorkspaceRunDialog
    issue={asking.asked.issue}
    action={asking.asked.action}
    workspace={asking.asked.workspace}
    oncancel={() => asking.cancel()}
    onconfirm={() => asking.confirm()}
  />
{/if}

<style>
  h4 {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    margin: var(--space-4) 0 var(--space-1);
    font-size: var(--text-xs);
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: var(--ink-faint);
  }

  .count {
    padding: 0 0.4rem;
    border-radius: 999px;
    background: var(--surface-3);
    color: var(--ink-muted);
    letter-spacing: 0;
  }

  .list,
  .log {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    margin: 0 0 var(--space-2);
    padding: 0;
    list-style: none;
  }

  .action {
    --state: var(--ink-faint);
    padding: var(--space-2);
    border: 1px solid var(--border);
    border-left: 3px solid var(--state);
    border-radius: var(--radius-sm);
    background: var(--surface-0);
    font-size: var(--text-sm);
  }

  .state-due,
  .state-running {
    --state: var(--accent);
  }

  .state-approval {
    --state: var(--warn);
  }

  .state-done {
    --state: var(--tone-done);
  }

  .state-failed {
    --state: var(--danger);
  }

  .action header,
  .log header {
    display: flex;
    align-items: baseline;
    gap: var(--space-2);
  }

  .bolt {
    color: var(--state);
  }

  .title {
    flex: 1;
    font-weight: 600;
  }

  .mode,
  .state {
    padding: 0 0.35rem;
    border-radius: 999px;
    background: var(--surface-3);
    color: var(--ink-muted);
    font-size: var(--text-xs);
  }

  .state {
    background: color-mix(in srgb, var(--state) 18%, var(--surface-0));
    color: var(--ink);
  }

  .trigger,
  .fired,
  .hint,
  .warn,
  .problem {
    margin: var(--space-1) 0 0;
    font-size: var(--text-xs);
  }

  .trigger,
  .fired,
  .hint {
    color: var(--ink-muted);
  }

  .warn {
    color: var(--warn);
  }

  .problem {
    color: var(--danger);
  }

  .sources {
    display: inline-flex;
    flex-wrap: wrap;
    gap: var(--space-1);
    margin-left: var(--space-1);
  }

  .ref {
    padding: 0 0.3rem;
    border: 1px dashed var(--border-strong);
    border-radius: var(--radius-sm);
    background: none;
    color: var(--ink-muted);
    font-family: var(--font-mono);
    font-size: var(--text-xs);
  }

  .ref.met {
    border-style: solid;
    border-color: var(--tone-done);
    color: var(--ink);
  }

  .command,
  .output {
    margin: var(--space-1) 0 0;
    padding: var(--space-1) var(--space-2);
    border-radius: var(--radius-sm);
    background: var(--surface-2);
    font-family: var(--font-mono);
    font-size: var(--text-xs);
    white-space: pre-wrap;
    word-break: break-word;
  }

  .output {
    max-height: 12rem;
    overflow: auto;
  }

  .prompt {
    margin-top: var(--space-1);
    padding: var(--space-1) var(--space-2);
    border-left: 2px solid var(--accent);
    background: var(--surface-1);
  }

  .buttons {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-1);
    margin-top: var(--space-2);
  }

  .run-result {
    margin: var(--space-2) 0;
    padding: var(--space-2);
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--surface-1);
    font-size: var(--text-sm);
  }

  .log li {
    padding: var(--space-2);
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--surface-0);
    font-size: var(--text-xs);
  }

  .at {
    color: var(--ink-faint);
  }

  .result {
    margin-left: auto;
    font-weight: 600;
  }

  .result-failed {
    color: var(--danger);
  }

  .result-ok,
  .result-delivered {
    color: var(--tone-done);
  }
</style>
