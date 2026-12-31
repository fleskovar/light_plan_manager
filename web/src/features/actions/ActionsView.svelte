<script lang="ts">
  import type { ActionRunDto, BoardActionDto } from '$shared';
  import { api } from '$lib/api/client.js';
  import Button from '$lib/ui/Button.svelte';
  import { useWorkspace } from '$lib/workspace/workspace.svelte.js';
  import { STATE_LABELS, asksForFolder, firedTogether, runDueNotice } from './model.js';

  /**
   * The Actions tab of the drawer: every action on the board, one row each,
   * with the button that fires the due ones. A row selects its issue, and the
   * side panel holds the buttons for one action. An action that runs in the
   * workspace fires only from there, because the run must name its issue.
   *
   * The list is read again whenever an action badge on the board changes, so
   * an auto action that fired on the server shows here without a click.
   */
  const workspace = useWorkspace();

  let actions = $state<BoardActionDto[]>([]);
  let busy = $state(false);
  let runs = $state<ActionRunDto[]>([]);

  const key = $derived(
    Object.values(workspace.nodes)
      .flatMap((node) => (node.kind === 'issue' ? node.actions.map((action) => `${node.id}/${action.id}:${action.state}`) : []))
      .join(','),
  );

  async function load(): Promise<void> {
    try {
      actions = (await api.boardActions()).actions;
    } catch (error) {
      workspace.report(error);
    }
  }

  $effect(() => {
    void key;
    void load();
  });

  const due = $derived(actions.filter((action) => action.state === 'due' && action.problems.length === 0));
  const runnable = $derived(firedTogether(actions));
  const waiting = $derived(actions.filter((action) => action.state === 'approval'));

  async function runDue(): Promise<void> {
    if (busy) return;
    busy = true;
    try {
      runs = (await api.runDueActions()).runs;
      workspace.notify('info', runDueNotice(runs));
      await load();
      await workspace.pull(true);
    } catch (error) {
      workspace.report(error);
    } finally {
      busy = false;
    }
  }

  const when = (iso: string): string => new Date(iso).toLocaleString();
</script>

<div class="actions-view">
  <div class="toolbar">
    <span class="summary">
      {actions.length} action{actions.length === 1 ? '' : 's'} · {due.length} due{waiting.length
        ? ` · ${waiting.length} waiting for approval`
        : ''}{due.length > runnable.length
        ? ` · ${due.length - runnable.length} to run from the issue`
        : ''}
    </span>
    <Button size="sm" variant="primary" disabled={busy || !runnable.length} onclick={runDue}>
      Run due actions
    </Button>
  </div>

  {#if runs.some((run) => run.prompt && run.outcome !== 'approval')}
    <div class="prompts">
      {#each runs.filter((run) => run.prompt && run.outcome !== 'approval') as run (run.issue + run.action)}
        <p><strong>{run.issue} {run.title}:</strong> {run.prompt}</p>
      {/each}
    </div>
  {/if}

  {#if actions.length}
    <table>
      <thead>
        <tr>
          <th>Issue</th>
          <th>Action</th>
          <th>Mode</th>
          <th>State</th>
          <th>Trigger</th>
          <th>Fired</th>
        </tr>
      </thead>
      <tbody>
        {#each actions as action (action.issue + '/' + action.id)}
          <tr
            class="state-{action.state}"
            class:selected={workspace.selection.primary === action.issue}
            onclick={() => workspace.selection.focus(action.issue)}
          >
            <td class="mono">{action.issue}</td>
            <td>
              <span class="title">{action.title}</span>
              <span class="detail">{action.run ? 'command' : ''}{asksForFolder(action) ? ' in the workspace' : ''}{action.run && action.prompt ? ' + ' : ''}{action.prompt
                  ? 'prompt'
                  : ''}</span>
            </td>
            <td>{action.mode}</td>
            <td><span class="state">{STATE_LABELS[action.state]}</span></td>
            <td class="trigger">{action.trigger}</td>
            <td class="fired">{action.fired ? `${when(action.fired.at)} · ${action.fired.result}` : ''}</td>
          </tr>
        {/each}
      </tbody>
    </table>
  {:else}
    <p class="empty">
      No issue holds an action yet. Select an issue and add one in the side panel, or run
      <code>lpm actions add</code>.
    </p>
  {/if}
</div>

<style>
  .actions-view {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    height: 100%;
    overflow: auto;
    padding: var(--space-2) var(--space-3);
    box-sizing: border-box;
    font-size: var(--text-sm);
  }

  .toolbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-2);
  }

  .summary {
    color: var(--ink-muted);
    font-size: var(--text-xs);
  }

  .prompts {
    padding: var(--space-2);
    border-left: 3px solid var(--accent);
    background: var(--surface-0);
  }

  .prompts p {
    margin: 0 0 var(--space-1);
  }

  table {
    width: 100%;
    border-collapse: collapse;
  }

  th {
    position: sticky;
    top: 0;
    padding: var(--space-1) var(--space-2);
    background: var(--surface-1);
    color: var(--ink-muted);
    font-size: var(--text-xs);
    font-weight: 600;
    text-align: left;
    border-bottom: 1px solid var(--border);
  }

  td {
    padding: var(--space-1) var(--space-2);
    border-bottom: 1px solid var(--border);
    vertical-align: top;
  }

  tr {
    --state: var(--ink-faint);
    cursor: pointer;
  }

  tr:hover,
  tr.selected {
    background: var(--accent-soft);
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

  .state {
    padding: 0 0.4rem;
    border-radius: 999px;
    background: color-mix(in srgb, var(--state) 18%, var(--surface-0));
    border: 1px solid var(--state);
    font-size: var(--text-xs);
    white-space: nowrap;
  }

  .mono {
    font-family: var(--font-mono);
    font-size: var(--text-xs);
  }

  .title {
    font-weight: 600;
  }

  .detail,
  .trigger,
  .fired {
    color: var(--ink-muted);
    font-size: var(--text-xs);
  }

  .detail {
    margin-left: var(--space-1);
  }

  .empty {
    color: var(--ink-faint);
    font-size: var(--text-sm);
  }
</style>
