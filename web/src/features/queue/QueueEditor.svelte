<script lang="ts">
  import { leaveOutOfQueue, offerInQueue, queueScopeOf, type QueueScopeLists } from '$shared';
  import Button from '$lib/ui/Button.svelte';
  import TypeIcon from '$lib/ui/TypeIcon.svelte';
  import { useWorkspace } from '$lib/workspace/workspace.svelte.js';
  import { parentLookup, queueTree, type QueueScope } from './queue.js';
  import { differsLabel, editorRows, sameLists, stateTitle, toggleAll } from './queue-editor.js';

  /**
   * The editor of the keys `queue_excluded` and `queue_included` in
   * `.lpm/config.yml`, which the **Edit** button of the queue panel opens.
   *
   * It lists the part of the plan that holds queue work, down to the open work
   * units. The box of a row is ticked while the queue offers the row. A switch
   * applies to everything inside the row, and a row inside can then be switched
   * back on its own. `src/shared/queue-scope.ts` holds that rule. Save writes
   * both lists, which change what every teammate and agent is offered.
   */
  interface Props {
    onclose: () => void;
  }

  let { onclose }: Props = $props();

  const workspace = useWorkspace();
  const saved = $derived(queueScopeOf(workspace.config));
  const parentOf = $derived(parentLookup(workspace.nodes));

  // The draft starts from the lists on disk, without the ids that the board no
  // longer holds. A pull while the editor is open does not change the draft.
  const onBoard = (id: string): boolean => workspace.nodes[id]?.kind === 'issue';
  const stored = queueScopeOf(workspace.config);
  let draft = $state.raw<QueueScopeLists>({
    excluded: stored.excluded.filter(onBoard),
    included: stored.included.filter(onBoard),
  });
  let saving = $state(false);
  let search = $state('');
  /** The rows somebody opened or folded: without a filter, and under the filter that is in the field. */
  let toggled = $state<Record<string, boolean>>({});
  let toggledInSearch = $state<Record<string, boolean>>({});

  const searching = $derived(search.trim() !== '');
  const tree = $derived(queueTree(workspace.nodes, workspace.config, draft, workspace.index));
  const rows = $derived(
    editorRows(tree, {
      config: workspace.config,
      search,
      toggled: searching ? toggledInSearch : toggled,
    }),
  );
  const changed = $derived(!sameLists(draft, saved));

  function fold(next: Record<string, boolean>): void {
    if (searching) toggledInSearch = { ...toggledInSearch, ...next };
    else toggled = { ...toggled, ...next };
  }

  function flip(row: QueueScope): void {
    const change = row.excludedBy === null ? leaveOutOfQueue : offerInQueue;
    draft = change(row.issue.id, draft, parentOf);
  }

  async function save(): Promise<void> {
    if (saving) return;
    saving = true;
    try {
      if (await workspace.setQueueScope(draft)) onclose();
    } finally {
      saving = false;
    }
  }
</script>

<div class="editor">
  <p class="help">
    The queue offers the ticked parts of the plan. A box also switches everything inside it, and you
    can then switch one item back. Saving changes what every teammate and agent is offered.
  </p>

  <div class="tools">
    <input
      type="search"
      bind:value={search}
      oninput={() => (toggledInSearch = {})}
      onkeydown={(event) => {
        if (event.key !== 'Escape' || !search) return;
        event.stopPropagation();
        search = '';
      }}
      placeholder="Filter by title, id or type"
      aria-label="Filter the parts of the plan"
    />
    <Button size="sm" variant="ghost" title="Open every row" onclick={() => fold(toggleAll(tree, true))}>
      Expand all
    </Button>
    <Button size="sm" variant="ghost" title="Fold every row" onclick={() => fold(toggleAll(tree, false))}>
      Collapse all
    </Button>
  </div>

  <ul class="tree">
    {#each rows as row (row.issue.id)}
      {@const differs = differsLabel(row)}
      <li class="row" class:out={row.excludedBy !== null} style="--level: {row.level}">
        {#if row.hasChildren}
          <button
            class="chevron"
            class:folded={!row.expanded}
            type="button"
            aria-expanded={row.expanded}
            aria-label="{row.expanded ? 'Fold' : 'Open'} {row.issue.id}"
            onclick={() => fold({ [row.issue.id]: !row.expanded })}
          >
            ▾
          </button>
        {:else}
          <span class="chevron" aria-hidden="true"></span>
        {/if}
        <label title="{stateTitle(row)} · {row.issue.title}">
          <input
            type="checkbox"
            checked={row.excludedBy === null}
            indeterminate={row.differs > 0}
            disabled={saving}
            onchange={() => flip(row)}
          />
          <span class="icon"><TypeIcon type={row.issue.type} depth={row.issue.depth} /></span>
          <span class="id">{row.issue.id}</span>
          <span class="title">{row.issue.title}</span>
          {#if differs}<span class="differs">{differs}</span>{/if}
          {#if !row.unit}<span class="count" title="Open work units inside it">{row.open}</span>{/if}
        </label>
      </li>
    {:else}
      <li class="empty">
        {searching ? 'Nothing matches the filter.' : 'The board holds no work for the queue yet.'}
      </li>
    {/each}
  </ul>

  <div class="actions">
    <Button
      size="sm"
      variant="ghost"
      disabled={saving || (!draft.excluded.length && !draft.included.length)}
      onclick={() => (draft = { excluded: [], included: [] })}
    >
      Include all
    </Button>
    <span class="spacer"></span>
    <Button size="sm" disabled={saving} onclick={onclose}>Cancel</Button>
    <Button size="sm" variant="primary" disabled={saving || !changed} onclick={save}>
      {saving ? 'Saving…' : 'Save'}
    </Button>
  </div>
</div>

<style>
  .editor {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }

  .help {
    flex: none;
    margin: 0;
    padding: var(--space-2) var(--space-3);
    color: var(--ink-muted);
    font-size: var(--text-xs);
    line-height: 1.45;
  }

  .tools {
    flex: none;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-1);
    padding: 0 var(--space-3) var(--space-2);
  }

  .tools input {
    flex: 1 1 100%;
    min-width: 0;
    padding: 0.25rem 0.5rem;
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
    background: var(--surface-0);
    font-size: var(--text-sm);
  }

  .tree {
    flex: 1;
    min-height: 0;
    overflow: auto;
    list-style: none;
    margin: 0;
    padding: 0 var(--space-3) var(--space-2);
  }

  .row {
    display: flex;
    align-items: center;
    padding-left: calc(var(--level) * 0.9rem);
    border-radius: var(--radius-sm);
    content-visibility: auto;
    contain-intrinsic-size: auto 1.6rem;
  }

  .row:hover {
    background: var(--surface-2);
  }

  .chevron {
    flex: none;
    width: 1.1rem;
    padding: 0;
    border: none;
    background: none;
    color: var(--ink-muted);
    font-size: var(--text-xs);
    line-height: 1;
    transition: transform var(--duration-fast);
  }

  .chevron.folded {
    transform: rotate(-90deg);
  }

  label {
    flex: 1;
    display: flex;
    align-items: center;
    gap: var(--space-1);
    min-width: 0;
    padding: 0.15rem 0;
    font-size: var(--text-sm);
    cursor: pointer;
  }

  .out label {
    color: var(--ink-faint);
  }

  .out .title {
    text-decoration: line-through;
  }

  .icon {
    display: inline-flex;
    color: var(--ink-muted);
  }

  .id {
    flex: none;
    font-family: var(--font-mono);
    font-size: var(--text-xs);
    color: var(--ink-muted);
  }

  .title {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .differs {
    flex: none;
    color: var(--warn);
    font-size: var(--text-xs);
  }

  .count {
    flex: none;
    min-width: 1.4rem;
    padding: 0 0.35rem;
    border-radius: 999px;
    background: var(--surface-2);
    color: var(--ink-muted);
    font-size: var(--text-xs);
    text-align: center;
  }

  .empty {
    padding: var(--space-2) 0;
    color: var(--ink-faint);
    font-size: var(--text-xs);
  }

  .actions {
    flex: none;
    display: flex;
    align-items: center;
    gap: var(--space-1);
    padding: var(--space-2) var(--space-3);
    border-top: 1px solid var(--border);
  }

  .spacer {
    flex: 1;
  }
</style>
