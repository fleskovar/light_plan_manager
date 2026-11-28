<script lang="ts">
  import { DEFAULT_QUEUE_WIDTH, excludedIdsOf, flagLabel, type IssueDto } from '$shared';
  import { useShell } from '$lib/app/shell.svelte.js';
  import Button from '$lib/ui/Button.svelte';
  import StatusChip from '$lib/ui/StatusChip.svelte';
  import Toggle from '$lib/ui/Toggle.svelte';
  import TypeIcon from '$lib/ui/TypeIcon.svelte';
  import { paneScale } from '$lib/ui/scale.js';
  import { assign, setStatus } from '$lib/workspace/mutations.js';
  import { useWorkspace } from '$lib/workspace/workspace.svelte.js';
  import {
    audienceOptions,
    buildQueue,
    claimantFor,
    laneStatus,
    markerOf,
    markerTitle,
    queueScopes,
    queueSections,
    toggleExclusion,
    type QueueCard,
    type QueueSection,
    type SectionId,
  } from './queue.js';
  import { QueueSequence } from './sequence.svelte.js';

  /**
   * The queue, down the left edge: what to pick up next, whether or not the
   * team plans in sprints.
   *
   * One column read top to bottom, the way a queue is: what is being worked
   * on, then what comes next — numbered, because the order *is* the point —
   * then what is waiting and on what, and the finished tail folded away at the
   * bottom. A rail runs down the left of it so the eye follows the line rather
   * than scanning a grid. `lpm task next` in the terminal answers the same
   * question with the same ordering; this is that answer with somewhere to put
   * your hands. Dropping a card into a section is one status change.
   *
   * The picker at the top narrows it to one person or role: exactly what
   * `lpm task next --user` would offer them, plus what they have in progress
   * and how much open work is routed to them — so a lead can read anybody's
   * queue, their own included, without switching identity.
   *
   * Above all of it sits the board's planning mode, because it decides what
   * this panel is: the queue inside the running sprints, or the whole board as
   * one continuous run. The row shows the label "Queue Mode" and a switch. On
   * is the value `queue` of the key `planning` in `.lpm/config.yml`, and off is
   * the value `periods`. It is board config (`lpm planning`), so flipping it
   * here changes what every teammate and agent is offered, and the "?" beside
   * it says so before anybody does.
   *
   * The numbers are the engine's (`QueueSequence`), not this file's.
   *
   * The "Under" picker narrows the panel to the work inside one issue of the
   * hierarchy, for example one epic. It is a way of reading, kept in the shell.
   *
   * The "Edit" button opens the editor of the key `queue_excluded` in
   * `.lpm/config.yml`. The editor lists each issue that holds queue work, with
   * a box that is ticked while the queue offers it. Save writes the list. Like
   * the planning mode, the key changes what every teammate and agent is offered.
   */
  interface Props {
    /** The width the workspace fitted this panel to; it scales the contents. */
    width: number;
  }

  let { width }: Props = $props();

  const workspace = useWorkspace();
  const shell = useShell();

  const AUDIENCE_GROUPS = [
    ['people', 'People'],
    ['roles', 'Roles'],
  ] as const;

  let search = $state('');
  let explaining = $state(false);
  let switching = $state(false);
  let hovering = $state<SectionId | null>(null);
  /** Sections somebody opened or closed. Absent means the section's default. */
  let toggled = $state<Partial<Record<SectionId, boolean>>>({});

  const audience = $derived(audienceOptions(workspace.nodes, workspace.me));
  // A remembered choice the board no longer has (a resource deleted, a view
  // switched) falls back to everybody's queue rather than to an empty one.
  const queueFor = $derived(
    audience.some((option) => option.id === shell.queueFor) ? shell.queueFor : null,
  );
  // The engine's sequence for whoever the queue is for, asked again only when
  // the board on disk, the mode or the reader changed.
  const sequence = new QueueSequence();
  $effect(() => {
    const snapshot = workspace.snapshot;
    if (snapshot) void sequence.refresh(snapshot, queueFor);
  });

  /** The ids the key `queue_excluded` holds on disk. */
  const savedExcluded = $derived(excludedIdsOf(workspace.config));
  /** The parts of the plan that hold queue work, as saved. */
  const scopes = $derived(
    queueScopes(workspace.nodes, workspace.config, new Set(savedExcluded), workspace.index),
  );
  // A remembered issue the board no longer has falls back to the whole board.
  const queueUnder = $derived(
    scopes.some((scope) => scope.issue.id === shell.queueUnder) ? shell.queueUnder : null,
  );

  const queue = $derived(
    buildQueue(
      workspace.nodes,
      workspace.config,
      { search, resourceId: queueFor, sequence: sequence.steps, under: queueUnder },
      workspace.index,
    ),
  );

  /** The editor of the key `queue_excluded`: open, and the list it is building. */
  let editing = $state(false);
  let saving = $state(false);
  let draft = $state<string[]>([]);
  const draftScopes = $derived(
    editing ? queueScopes(workspace.nodes, workspace.config, new Set(draft), workspace.index) : [],
  );
  const draftChanged = $derived(
    draft.length !== savedExcluded.length || draft.some((id, at) => id !== savedExcluded[at]),
  );

  function startEditing(): void {
    // An id the board no longer holds would make the save fail, so it goes.
    draft = savedExcluded.filter((id) => workspace.nodes[id]?.kind === 'issue');
    editing = true;
  }

  async function saveExcluded(): Promise<void> {
    if (saving) return;
    saving = true;
    try {
      if (await workspace.setQueueExcluded(draft)) editing = false;
    } finally {
      saving = false;
    }
  }

  const typeLabel = (type: string): string => workspace.config.types[type]?.label ?? type;
  const indent = (level: number): string => '\u00a0\u00a0'.repeat(level);
  const sequenced = $derived(sequence.steps !== null);
  const queueMode = $derived(workspace.planning === 'queue');
  const modeTitle = $derived(
    !workspace.canPlanWithPeriods
      ? 'This board declares no period types, so Queue Mode is always on'
      : queueMode
        ? 'On: the board is one continuous queue. Switch off to plan with sprints and PIs.'
        : 'Off: the board plans with sprints and PIs. Switch on to work the board as one queue.',
  );

  async function choose(planning: 'periods' | 'queue'): Promise<void> {
    if (switching || planning === workspace.planning) return;
    switching = true;
    try {
      await workspace.setPlanning(planning);
    } finally {
      switching = false;
    }
  }
  const sections = $derived(queueSections(queue));

  const isFolded = (section: QueueSection): boolean => toggled[section.id] ?? section.folded;

  function toggle(section: QueueSection): void {
    toggled = { ...toggled, [section.id]: !isFolded(section) };
  }

  function drop(section: QueueSection, event: DragEvent): void {
    const id = event.dataTransfer?.getData('application/x-lpm-issue');
    hovering = null;
    if (!id || !section.dropsInto) return;
    event.preventDefault();
    const status = laneStatus(workspace.config, section.dropsInto);
    if (status) setStatus(workspace, [id], status);
  }

  function move(issue: IssueDto, lane: 'active' | 'done'): void {
    const status = laneStatus(workspace.config, lane);
    if (!status) return;
    const claimant = lane === 'active' ? claimantFor(issue, queue.forResource) : null;
    if (claimant) assign(workspace, [issue.id], claimant);
    setStatus(workspace, [issue.id], status);
  }

  /** Who a card belongs to, said only where the picker does not already say it. */
  function ownerOf(card: QueueCard): string | null {
    if (card.route === 'pool' && card.pool) return `via ${card.pool.title}`;
    if (queue.forResource) return null;
    if (!card.issue.assignee) return 'unassigned';
    return workspace.node(card.issue.assignee)?.title ?? card.issue.assignee;
  }

  const amount = (effort: number, issues: number): string =>
    workspace.config.effortAttribute ? `${effort}` : `${issues} ${issues === 1 ? 'issue' : 'issues'}`;

  function collapse(): void {
    workspace.doc.queue.open = false;
    workspace.scheduleSave();
  }

  const effortLabel = (card: QueueCard): string =>
    workspace.config.effortAttribute && card.effort ? `${card.effort}` : '';
</script>

<aside
  class="queue ui-scale"
  aria-label="Queue"
  style="width: {width}px; --ui-scale: {paneScale(width, DEFAULT_QUEUE_WIDTH)}"
>
  <div class="mode">
    <span class="mode-label">Queue Mode</span>
    <Toggle
      checked={queueMode}
      label="Queue Mode"
      disabled={switching || !workspace.canPlanWithPeriods}
      title={modeTitle}
      onchange={(on) => choose(on ? 'queue' : 'periods')}
    />
    <button
      class="help"
      class:on={explaining}
      type="button"
      aria-expanded={explaining}
      aria-controls="planning-help"
      title="What does Queue Mode do?"
      onclick={() => (explaining = !explaining)}
    >
      ?
    </button>
  </div>

  {#if explaining}
    <div class="explain" id="planning-help">
      <p>
        <strong>Off.</strong> The board plans with sprints and PIs, and the queue follows the
        timeline. Work in the running sprint comes first and later sprints wait their turn. A
        switched-off period holds its work back, and a squad's sprint is offered only to that squad.
      </p>
      <p>
        <strong>On.</strong> The whole board is one big PI holding one big sprint, with
        everything inside it. Every period is ignored, so the order is priority, then column, then
        the feature already under way, then how much finishing a task unblocks.
      </p>
      <p>
        Switching changes no issue. Periods, dates and switches stay on every document, and switching
        back gives the plan back exactly as it was. It is a board setting, so it changes what
        everybody is offered — <code>lpm task next</code>, agents and this panel alike. From a
        terminal: <code>lpm planning queue</code> or <code>lpm planning periods</code>.
      </p>
      <p>
        The numbers are the engine's own sequence (<code>lpm queue simulate</code>): the order
        developers and agents will be handed the work.
      </p>
      <p>
        <strong>Under</strong> shows only the work inside one epic, feature or other part of the
        plan. It changes nothing on the board.
      </p>
      <p>
        <strong>Edit</strong> chooses which parts of the plan the queue offers. Clear the box of an
        epic or a feature, and the queue stops offering the work inside it. Work in progress stays in
        the panel. The list is board config (<code>queue_excluded</code> in
        <code>.lpm/config.yml</code>), so it changes what everybody is offered. From a terminal:
        <code>lpm queue exclude</code> and <code>lpm queue include</code>.
      </p>
      <button type="button" class="dismiss" onclick={() => (explaining = false)}>Got it</button>
    </div>
  {/if}

  <header class="top">
    <div class="heading">
      <h2>Queue</h2>
      <span class="summary">
        {queue.active.length} in progress · {queue.ready.length} next · {queue.blocked.length} waiting
      </span>
      {#if queueMode}
        <!-- The omni reading said out loud: no sprint is drawn anywhere in
             this mode, so the panel names the one run everything is in. -->
        <span class="omni" title="Every period is ignored: the board is one continuous run">
          One PI › one sprint › all {queue.total} work units
        </span>
      {/if}
      {#if sequence.error}
        <span class="stale" title={sequence.error}>Order is approximate: the engine did not answer</span>
      {/if}
      {#if savedExcluded.length && !editing}
        <span class="excluded-note" title={savedExcluded.join(', ')}>
          {savedExcluded.length} {savedExcluded.length === 1 ? 'part' : 'parts'} of the plan excluded
        </span>
      {/if}
    </div>
    <button
      class="edit"
      class:on={editing}
      type="button"
      aria-pressed={editing}
      disabled={workspace.mode === 'templates'}
      title="Choose which epics and features the queue offers"
      onclick={() => (editing ? (editing = false) : startEditing())}
    >
      Edit
    </button>
    <button class="collapse" type="button" title="Hide the queue" onclick={collapse}>◂</button>
  </header>

  {#if editing}
    <div class="editor">
      <p class="editor-help">
        Ticked parts of the plan are in the queue. Clear a box to stop offering the work inside it.
        Saving changes what every teammate and agent is offered.
      </p>
      <ul class="tree">
        {#each draftScopes as scope (scope.issue.id)}
          {@const inherited = scope.excludedBy !== null && scope.excludedBy !== scope.issue.id}
          <li class="row" class:out={scope.excludedBy !== null}>
            <label
              title={inherited
                ? `Excluded with ${scope.excludedBy}`
                : scope.excludedBy
                  ? 'Not in the queue'
                  : 'In the queue'}
            >
              <span class="indent" aria-hidden="true">{indent(scope.level)}</span>
              <input
                type="checkbox"
                checked={scope.excludedBy === null}
                disabled={inherited || saving}
                onchange={() => (draft = toggleExclusion(workspace.nodes, draft, scope.issue.id))}
              />
              <span class="icon">
                <TypeIcon type={scope.issue.type} depth={scope.issue.depth} />
              </span>
              <span class="id">{scope.issue.id}</span>
              <span class="row-title">{scope.issue.title}</span>
              <span class="count" title="Open work units inside it">{scope.open}</span>
            </label>
          </li>
        {:else}
          <li class="empty">No epic or feature holds work for the queue yet.</li>
        {/each}
      </ul>
      <div class="editor-actions">
        <Button size="sm" variant="ghost" disabled={saving || !draft.length} onclick={() => (draft = [])}>
          Include all
        </Button>
        <span class="spacer"></span>
        <Button size="sm" disabled={saving} onclick={() => (editing = false)}>Cancel</Button>
        <Button size="sm" variant="primary" disabled={saving || !draftChanged} onclick={saveExcluded}>
          {saving ? 'Saving…' : 'Save'}
        </Button>
      </div>
    </div>
  {:else}

  <div class="filter">
    {#if audience.length > 1}
      <label class="audience">
        <span>Queue for</span>
        <select
          value={queueFor ?? ''}
          onchange={(event) => (shell.queueFor = event.currentTarget.value || null)}
        >
          {#each audience.filter((option) => option.group === 'everyone' || option.group === 'me') as option (option.id)}
            <option value={option.id ?? ''}>{option.label}</option>
          {/each}
          {#each AUDIENCE_GROUPS as [group, label] (group)}
            {@const members = audience.filter((option) => option.group === group)}
            {#if members.length}
              <optgroup {label}>
                {#each members as option (option.id)}
                  <option value={option.id}>{option.label}</option>
                {/each}
              </optgroup>
            {/if}
          {/each}
        </select>
      </label>
    {/if}

    {#if queue.workload}
      {@const load = queue.workload}
      {@const measured = !!workspace.config.effortAttribute && load.capacity > 0}
      <div class="workload" class:over={measured && load.assigned > load.capacity}>
        <span>
          <strong>{amount(load.assigned, load.assignedIssues)}</strong> assigned
          {#if load.pooledIssues}· {amount(load.pooled, load.pooledIssues)} in pools{/if}
          {#if measured}· capacity {load.capacity}{/if}
        </span>
        {#if measured}
          <span class="meter" title="{Math.round((load.assigned / load.capacity) * 100)}% of capacity assigned">
            <span class="fill" style="width: {Math.min(100, (load.assigned / load.capacity) * 100)}%"></span>
          </span>
        {/if}
      </div>
    {/if}

    {#if scopes.length}
      <label class="audience">
        <span>Under</span>
        <select
          value={queueUnder ?? ''}
          onchange={(event) => (shell.queueUnder = event.currentTarget.value || null)}
        >
          <option value="">The whole board</option>
          {#each scopes as scope (scope.issue.id)}
            <option value={scope.issue.id}>
              {indent(scope.level)}{typeLabel(scope.issue.type)} {scope.issue.id} · {scope.issue.title}{scope.excludedBy
                ? ' (excluded)'
                : ''}
            </option>
          {/each}
        </select>
      </label>
    {/if}

    <input bind:value={search} placeholder="Filter by title, id or type" aria-label="Filter the queue" />
  </div>

  <ol class="flow">
    {#each sections as section (section.id)}
      {@const folded = isFolded(section)}
      <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
      <li
        class="section {section.id}"
        class:over={hovering === section.id}
        ondragover={(event) => {
          if (!section.dropsInto) return;
          event.preventDefault();
          hovering = section.id;
        }}
        ondragleave={() => (hovering = null)}
        ondrop={(event) => drop(section, event)}
      >
        <button
          class="section-head"
          type="button"
          title={section.hint}
          aria-expanded={!folded}
          onclick={() => toggle(section)}
        >
          <span class="node" aria-hidden="true"></span>
          <span class="label">{section.label}</span>
          <span class="count">{section.cards.length}</span>
          <span class="chevron" class:folded aria-hidden="true">▾</span>
        </button>

        {#if !folded}
          {#if section.cards.length}
            <ol class="cards">
              {#each section.cards as card, position (card.issue.id)}
                {@const first = section.numbered && position === 0}
                {@const owner = ownerOf(card)}
                <li
                  class="card"
                  class:first
                  class:selected={workspace.selection.has(card.issue.id)}
                  draggable={section.id !== 'done'}
                  ondragstart={(event) => {
                    event.dataTransfer?.setData('application/x-lpm-issue', card.issue.id);
                    event.dataTransfer?.setData('text/plain', card.issue.title);
                  }}
                >
                  <span class="marker" title={markerTitle(card, section, sequenced)}>
                    {markerOf(card, section, position, sequenced)}
                  </span>

                  <div class="box">
                    <button
                      class="open"
                      type="button"
                      onclick={() => workspace.selection.focus(card.issue.id)}
                    >
                      <span class="head">
                        <span class="icon">
                          <TypeIcon type={card.issue.type} depth={card.issue.depth} />
                        </span>
                        <span class="id">{card.issue.id}</span>
                        <StatusChip config={workspace.config} status={card.issue.status} />
                        {#if effortLabel(card)}<span class="effort">{effortLabel(card)}</span>{/if}
                        {#if first}<span class="next-tag">Next</span>{/if}
                      </span>
                      <span class="title">{card.issue.title}</span>
                      {#if card.lineage.length || owner}
                        <span class="meta">
                          {#if owner}<span class="owner">{owner}</span>{/if}
                          {#if card.lineage.length}
                            <span class="lineage" title={card.lineage.join(' › ')}>
                              {card.lineage[card.lineage.length - 1]}
                            </span>
                          {/if}
                        </span>
                      {/if}
                    </button>

                    {#if section.id !== 'done'}
                      <div class="foot">
                        {#if (section.id === 'waiting' || section.id === 'now') && card.issue.flag}
                          <span class="blockers">⚑ {flagLabel(card.issue.flag)}</span>
                        {:else if section.id === 'waiting'}
                          <span
                            class="blockers"
                            title={card.blockedBy.map((blocker) => blocker.title).join(', ')}
                          >
                            waiting on {card.blockedBy.map((blocker) => blocker.id).join(', ')}
                          </span>
                        {:else if card.unblocks}
                          <span class="unblocks">unblocks {card.unblocks}</span>
                        {/if}
                        <span class="spacer"></span>
                        {#if section.id === 'next'}
                          <button type="button" class="action" onclick={() => move(card.issue, 'active')}>
                            Start
                          </button>
                        {:else if section.id === 'now'}
                          <button type="button" class="action" onclick={() => move(card.issue, 'done')}>
                            Finish
                          </button>
                        {/if}
                      </div>
                    {/if}
                  </div>
                </li>
              {/each}
            </ol>
          {:else}
            <p class="empty">{section.empty}</p>
          {/if}
        {/if}
      </li>
    {/each}
  </ol>

  <p class="hint">Drag a card between sections to start or finish it.</p>
  {/if}
</aside>

<style>
  .queue {
    /* The gutter the rail runs down, and the markers sit centred on. */
    --rail: 1.75rem;

    flex: none;
    display: flex;
    flex-direction: column;
    min-height: 0;
    background: var(--surface-1);
  }

  .mode {
    flex: none;
    display: flex;
    align-items: center;
    gap: var(--space-2);
    padding: var(--space-2) var(--space-3);
    border-bottom: 1px solid var(--border);
    background: var(--surface-2);
  }

  .mode-label {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--ink);
    font-size: var(--text-sm);
    font-weight: 600;
  }

  .help {
    /* The label and the switch sit together at the left. The help button
       takes the right end of the row. */
    margin-left: auto;
    flex: none;
    display: grid;
    place-items: center;
    width: 1.4rem;
    height: 1.4rem;
    padding: 0;
    border: 1px solid var(--border);
    border-radius: 50%;
    background: var(--surface-1);
    color: var(--ink-muted);
    font-size: var(--text-xs);
    font-weight: 700;
    line-height: 1;
  }

  .help:hover,
  .help.on {
    border-color: var(--accent);
    color: var(--accent);
  }

  .explain {
    flex: none;
    max-height: 45%;
    overflow: auto;
    padding: var(--space-2) var(--space-3);
    border-bottom: 1px solid var(--border);
    background: var(--accent-soft);
    color: var(--ink);
    font-size: var(--text-xs);
    line-height: 1.45;
  }

  .explain p {
    margin: 0 0 var(--space-2);
  }

  .explain code {
    font-family: var(--font-mono);
  }

  .dismiss {
    padding: 0 0.5rem;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--surface-1);
    font-size: var(--text-xs);
  }

  .omni {
    color: var(--accent);
    font-size: var(--text-xs);
    font-weight: 600;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .stale {
    color: var(--warn);
    font-size: var(--text-xs);
  }

  .top {
    flex: none;
    display: flex;
    align-items: center;
    gap: var(--space-2);
    padding: var(--space-2) var(--space-3);
    border-bottom: 1px solid var(--border);
  }

  .heading {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
  }

  h2 {
    margin: 0;
    font-size: var(--text-md);
  }

  .summary {
    color: var(--ink-faint);
    font-size: var(--text-xs);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .excluded-note {
    color: var(--warn);
    font-size: var(--text-xs);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .edit {
    flex: none;
    padding: 0 0.5rem;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--surface-1);
    color: var(--ink-muted);
    font-size: var(--text-xs);
  }

  .edit:hover:not(:disabled),
  .edit.on {
    border-color: var(--accent);
    color: var(--accent);
  }

  .editor {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }

  .editor-help {
    flex: none;
    margin: 0;
    padding: var(--space-2) var(--space-3);
    color: var(--ink-muted);
    font-size: var(--text-xs);
    line-height: 1.45;
  }

  .tree {
    flex: 1;
    min-height: 0;
    overflow: auto;
    list-style: none;
    margin: 0;
    padding: 0 var(--space-3) var(--space-2);
  }

  .row label {
    display: flex;
    align-items: center;
    gap: var(--space-1);
    min-width: 0;
    padding: 0.15rem 0;
    font-size: var(--text-sm);
    cursor: pointer;
  }

  .row.out label {
    color: var(--ink-faint);
  }

  .row.out .row-title {
    text-decoration: line-through;
  }

  .indent {
    flex: none;
    white-space: pre;
  }

  .row-title {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .editor-actions {
    flex: none;
    display: flex;
    align-items: center;
    gap: var(--space-1);
    padding: var(--space-2) var(--space-3);
    border-top: 1px solid var(--border);
  }

  .collapse {
    border: none;
    background: none;
    color: var(--ink-muted);
    line-height: 1;
    padding: var(--space-1) var(--space-2);
    border-radius: var(--radius-sm);
  }

  .collapse:hover {
    background: var(--surface-2);
    color: var(--ink);
  }

  .filter {
    flex: none;
    padding: var(--space-2) var(--space-3);
  }

  .filter {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
  }

  .audience {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    font-size: var(--text-xs);
    color: var(--ink-muted);
  }

  .audience select {
    flex: 1;
    min-width: 0;
    padding: 0.2rem 0.4rem;
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
    background: var(--surface-1);
    font-size: var(--text-sm);
  }

  .workload {
    display: flex;
    flex-direction: column;
    gap: var(--space-1);
    padding: var(--space-2);
    border-radius: var(--radius-md);
    background: var(--surface-2);
    color: var(--ink-muted);
    font-size: var(--text-xs);
  }

  .workload strong {
    color: var(--ink);
  }

  .meter {
    height: 4px;
    border-radius: 999px;
    background: var(--surface-3);
    overflow: hidden;
  }

  .fill {
    display: block;
    height: 100%;
    background: var(--accent);
  }

  .workload.over .fill {
    background: var(--danger);
  }

  .workload.over strong {
    color: var(--danger);
  }

  .filter input {
    width: 100%;
    padding: 0.25rem 0.5rem;
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
    background: var(--surface-0);
    font-size: var(--text-sm);
  }

  .flow,
  .cards {
    list-style: none;
    margin: 0;
    padding: 0;
  }

  .flow {
    flex: 1;
    min-height: 0;
    overflow: auto;
    padding: 0 var(--space-3) var(--space-3);
  }

  /* Each section carries its own stretch of the rail, so the line is solid
     where work is moving and dashed where it is waiting. */
  .section {
    --tone: var(--ink-faint);
    --rail-style: solid;

    position: relative;
    padding-bottom: var(--space-2);
    border-radius: var(--radius-md);
  }

  .section::before {
    content: '';
    position: absolute;
    top: 0;
    bottom: 0;
    left: calc(var(--rail) / 2 - 1px);
    border-left: 2px var(--rail-style) color-mix(in srgb, var(--tone) 45%, transparent);
  }

  .section:last-child::before {
    bottom: auto;
    height: 1rem;
  }

  .section.now {
    --tone: var(--tone-active);
  }

  .section.next {
    --tone: var(--accent);
  }

  .section.waiting {
    --tone: var(--warn);
    --rail-style: dashed;
  }

  .section.done {
    --tone: var(--tone-done);
  }

  .section.over {
    background: var(--accent-soft);
    outline: 1px dashed var(--accent);
  }

  .section-head {
    position: relative;
    display: grid;
    grid-template-columns: var(--rail) 1fr auto auto;
    align-items: center;
    gap: var(--space-1);
    width: 100%;
    padding: var(--space-2) 0 var(--space-1);
    border: none;
    background: none;
    text-align: left;
  }

  .node {
    justify-self: center;
    width: 0.7rem;
    height: 0.7rem;
    border-radius: 2px;
    background: var(--tone);
    transform: rotate(45deg);
    box-shadow: 0 0 0 3px var(--surface-1);
  }

  .label {
    font-size: var(--text-xs);
    font-weight: 700;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--ink-muted);
  }

  .count {
    min-width: 1.4rem;
    padding: 0 0.35rem;
    border-radius: 999px;
    background: var(--surface-2);
    color: var(--ink-muted);
    font-size: var(--text-xs);
    text-align: center;
  }

  .chevron {
    color: var(--ink-faint);
    font-size: var(--text-xs);
    transition: transform var(--duration-fast);
  }

  .chevron.folded {
    transform: rotate(-90deg);
  }

  .cards {
    display: flex;
    flex-direction: column;
    gap: var(--space-1);
  }

  .card {
    position: relative;
    display: grid;
    grid-template-columns: var(--rail) 1fr;
    align-items: start;
    content-visibility: auto;
    contain-intrinsic-size: auto 3.5rem;
  }

  .card[draggable='true'] {
    cursor: grab;
  }

  .marker {
    justify-self: center;
    margin-top: var(--space-2);
    display: grid;
    place-items: center;
    width: 1.2rem;
    height: 1.2rem;
    border: 2px solid var(--tone);
    border-radius: 50%;
    background: var(--surface-1);
    color: var(--tone);
    font-size: 0.625rem;
    font-weight: 700;
    line-height: 1;
  }

  .now .marker {
    background: var(--tone);
    /* The marker is filled, so its step number takes the panel's surface
       colour. With the default `--tone` the number had the colour of its own
       background and could not be read. */
    color: var(--surface-1);
    animation: pulse 2s ease-out infinite;
  }

  .waiting .marker {
    border-style: dashed;
  }

  .done .marker {
    width: 1rem;
    height: 1rem;
    border-width: 1.5px;
    font-size: 0.55rem;
  }

  .card.first .marker {
    background: var(--accent);
    border-color: var(--accent);
    color: var(--accent-ink);
  }

  @keyframes pulse {
    0% {
      box-shadow: 0 0 0 0 color-mix(in srgb, var(--tone) 55%, transparent);
    }
    100% {
      box-shadow: 0 0 0 6px transparent;
    }
  }

  .box {
    min-width: 0;
    display: flex;
    flex-direction: column;
    padding: var(--space-2);
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
    background: var(--surface-1);
    transition:
      border-color var(--duration-fast),
      box-shadow var(--duration-fast);
  }

  .card:hover .box {
    border-color: var(--border-strong);
    box-shadow: var(--shadow-sm);
  }

  .card.first .box {
    border-color: color-mix(in srgb, var(--accent) 60%, var(--border));
    background: color-mix(in srgb, var(--accent) 5%, var(--surface-1));
  }

  .waiting .box {
    border-style: dashed;
    background: var(--surface-0);
  }

  .done .box {
    padding: var(--space-1) var(--space-2);
    opacity: 0.75;
  }

  .card.selected .box {
    outline: 2px solid var(--accent);
    outline-offset: -1px;
  }

  .open {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 0.15rem;
    min-width: 0;
    padding: 0;
    border: none;
    background: none;
    text-align: left;
  }

  .head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-1);
    font-size: var(--text-xs);
  }

  .icon {
    display: inline-flex;
    color: var(--ink-muted);
  }

  .id {
    font-family: var(--font-mono);
    color: var(--ink-muted);
  }

  .effort {
    padding: 0 0.3rem;
    border-radius: 999px;
    background: var(--surface-3);
    font-weight: 600;
  }

  .next-tag {
    margin-left: auto;
    padding: 0 0.4rem;
    border-radius: 999px;
    background: var(--accent);
    color: var(--accent-ink);
    font-weight: 700;
  }

  .title {
    font-size: var(--text-sm);
    line-height: 1.3;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }

  .done .title {
    font-size: var(--text-xs);
    -webkit-line-clamp: 1;
    line-clamp: 1;
  }

  .meta {
    display: flex;
    align-items: baseline;
    gap: var(--space-2);
    min-width: 0;
    max-width: 100%;
  }

  .owner {
    flex: none;
    color: var(--ink-muted);
    font-size: var(--text-xs);
    font-weight: 600;
  }

  .lineage {
    min-width: 0;
    max-width: 100%;
    color: var(--ink-faint);
    font-size: var(--text-xs);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .foot {
    display: flex;
    align-items: center;
    gap: var(--space-1);
    min-height: 1.2rem;
    margin-top: var(--space-1);
    font-size: var(--text-xs);
    color: var(--ink-faint);
  }

  .unblocks {
    color: var(--accent);
  }

  .blockers {
    color: var(--warn);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .spacer {
    flex: 1;
  }

  /* The actions stay out of the way until the card is pointed at, except on
     the next one up — that card is asking to be started. */
  .action {
    padding: 0 0.5rem;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--surface-1);
    font-size: var(--text-xs);
    opacity: 0;
    transition: opacity var(--duration-fast);
  }

  .card:hover .action,
  .card:focus-within .action,
  .card.first .action {
    opacity: 1;
  }

  @media (hover: none) {
    .action {
      opacity: 1;
    }
  }

  .action:hover {
    border-color: var(--accent);
    color: var(--accent);
  }

  .card.first .action {
    border-color: var(--accent);
    background: var(--accent);
    color: var(--accent-ink);
  }

  .empty {
    margin: 0 0 0 var(--rail);
    padding: var(--space-1) 0 var(--space-2);
    color: var(--ink-faint);
    font-size: var(--text-xs);
  }

  .hint {
    flex: none;
    margin: 0;
    padding: var(--space-2) var(--space-3);
    border-top: 1px solid var(--border);
    color: var(--ink-faint);
    font-size: var(--text-xs);
  }
</style>
