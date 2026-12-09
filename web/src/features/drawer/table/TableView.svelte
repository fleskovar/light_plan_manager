<script lang="ts">
  import { tick, untrack } from 'svelte';
  import type { AttributeDto, NodeDto } from '$shared';
  import { openIssueWindow } from '$lib/app/issue-window.js';
  import { issueHash } from '$lib/app/router.svelte.js';
  import { useShell } from '$lib/app/shell.svelte.js';
  import { ancestorsOf, nodesOfKind, subtreeIds } from '$lib/board/selectors.js';
  import type { MenuEntry } from '$lib/ui/menu/types.js';
  import { useWorkspace } from '$lib/workspace/workspace.svelte.js';
  import { isDisplayed } from '$features/canvas/visibility.js';
  import { useRemoteState } from '$features/drawer/remote/remote.svelte.js';
  import MultiSelect from '$lib/ui/fields/MultiSelect.svelte';
  import { QUICK_FILTERS, filterMatcher, foldToDepth, levelChoices, type QuickFilter } from './filters.js';
  import { buildRows } from './rows.js';
  import { canvasSortKeys, columnComparator, type SortColumn, type SortDir } from './sort.js';
  import { branchEntries, parentBranch, type BranchRequest } from './branch.js';
  import { expansionEntries, liveExpansions, unfoldFor, withExpansion } from './expansion.js';
  import type { ListHost } from './host.js';
  import { drawerHost } from './host.svelte.js';
  import { windowSlice, rowOffset } from './windowing.js';
  import {
    emptyFacet,
    faceted,
    facetKeep,
    availableStatuses,
    availableTypes,
    availableAssignees,
    availablePeriods,
    type FacetState,
  } from './facet.js';
  import { computeSubtreeMembership } from './subtrees.js';
  import TableRow from './TableRow.svelte';

  /**
   * The whole board as a tree of rows, for quick edits and side-by-side reading.
   * Selecting a row selects the node everywhere, which is what makes clicking
   * here move the canvas — and, the other way round, selecting a node anywhere
   * else scrolls this list to it and opens whatever it was buried under.
   *
   * The controls take one toolbar row: the search field, the menus **Show**,
   * **Filters**, **Fold** and **Columns**, the count and the pop-out button.
   * A second row lists each active filter as a chip with a remove button. It
   * shows only while a filter is active.
   *
   * A double-click on a row, outside its fields, opens the issue window, as a
   * double-click on a node of the canvas does in read mode. The link ↗ after
   * the id opens the same window.
   *
   * The table shows in the drawer and in the list window. `host` is the
   * difference between the two. @see ./host.ts
   */
  interface Props {
    /** How the table reaches the canvas. Absent: the canvas of this tab. */
    host?: ListHost;
  }

  let { host: given }: Props = $props();

  const workspace = useWorkspace();
  const shell = useShell();
  const remote = useRemoteState();
  // svelte-ignore state_referenced_locally
  const host = given ?? drawerHost(workspace, shell, remote);

  let collapsed = $state<Record<string, true>>({});
  let search = $state('');
  let filter = $state<QuickFilter>('all');
  let scroller = $state<HTMLElement | null>(null);
  let sortColumn = $state<SortColumn>('title');
  let sortDir = $state<SortDir>('asc');
  let facet = $state<FacetState>(emptyFacet());
  let hiddenColumns = $state(new Set<string>());
  /** True while the panel of the Filters button is open. */
  let filtersOpen = $state(false);
  let filtersButton = $state<HTMLElement | null>(null);
  let filtersPanel = $state<HTMLElement | null>(null);
  /**
   * The document whose branch the list shows, or null for the whole board.
   * Set by **Reveal parent** and **Reveal children** on a row. @see ./branch.ts
   */
  let branch = $state<string | null>(null);
  /** The branch, while the board still holds its document. */
  const branchRoot = $derived(branch && workspace.nodes[branch] ? branch : null);
  const branchNode = $derived(branchRoot ? workspace.nodes[branchRoot]! : null);
  /**
   * The rows whose subtree **Expand in table** added to the list.
   * @see ./expansion.ts
   */
  let expanded = $state.raw<ReadonlySet<string>>(new Set());
  const included = $derived(liveExpansions(workspace.nodes, expanded));

  const members = $derived(host.members);
  const visibility = $derived(host.visibility);
  const displayed = $derived(
    new Set([...visibility].filter(([, state]) => isDisplayed(state)).map(([id]) => id)),
  );

  // Stable empty set so matcher doesn't track `members` as a dependency when
  // the active filter isn't `canvas`. Without this, ticking a single "on
  // canvas" box invalidates matcher and rebuilds every row on the board.
  const NO_MEMBERS = new Set<string>();

  const matcher = $derived(
    filterMatcher(filter, {
      nodes: workspace.nodes,
      config: workspace.config,
      members: filter === 'canvas' ? new Set(members) : NO_MEMBERS,
      displayed: filter === 'drawn' ? displayed : NO_MEMBERS,
    }),
  );

  // Computed only while the list sorts by **View**, for the same reason as
  // `NO_MEMBERS`: a fold on the canvas must not reorder a list sorted by title.
  const canvasKeys = $derived(
    sortColumn === 'canvas' ? canvasSortKeys(workspace.nodes, visibility) : undefined,
  );

  const sortComparator = $derived(
    columnComparator(sortColumn, sortDir, workspace.config, workspace.nodes, { canvas: canvasKeys }),
  );

  const facetPred = $derived(facetKeep(facet, workspace.nodes));

  const combined = $derived((node: NodeDto): boolean => {
    return (!matcher || matcher(node)) && facetPred(node);
  });

  const rows = $derived(
    buildRows(workspace.nodes, {
      // Whichever collection the view is over: the table is the registry's
      // only reading, so it has to follow the mode. @see Workspace.nodeKind
      kind: workspace.nodeKind,
      search,
      keep: combined,
      isExpanded: (id) => !collapsed[id],
      compare: sortComparator,
      root: branchRoot ?? undefined,
      include: included,
    }, workspace.index),
  );

  // -- virtual scrolling ----------------------------------------------------
  const ROW_HEIGHT = 32; // px; matched by CSS `height` on td
  const OVERSCAN = 5;
  let scrollTop = $state(0);
  let viewHeight = $state(0);

  function onScroll(): void {
    if (!scroller) return;
    scrollTop = scroller.scrollTop;
    viewHeight = scroller.clientHeight;
  }

  const slice = $derived(windowSlice(scrollTop, viewHeight, ROW_HEIGHT, rows.length, OVERSCAN));
  const visibleRows = $derived(rows.slice(slice.start, slice.start + slice.count));

  const levels = $derived(levelChoices(workspace.config));

  /**
   * Follow the selection, wherever it was made. Opening the ancestors first is
   * the point: a story selected on the canvas is usually folded away in here,
   * and scrolling to a row that is not rendered would do nothing at all.
   */
  $effect(() => {
    const id = workspace.selection.primary;
    if (!id) return;
    untrack(() => void reveal(id));
  });

  async function reveal(id: string): Promise<void> {
    const buried = ancestorsOf(workspace.nodes, id)
      .map((ancestor) => ancestor.id)
      .filter((ancestorId) => collapsed[ancestorId]);
    if (buried.length) {
      for (const ancestorId of buried) delete collapsed[ancestorId];
      await tick();
    }
    // Find the row index and scroll to its pixel offset. Works with
    // virtualization: the scroller is told where to go, and the next
    // scroll event recomputes the window around it. A row that is already
    // on screen keeps the scroll position.
    const index = rows.findIndex((row) => row.node.id === id);
    if (index < 0 || !scroller) return;
    const top = rowOffset(index, ROW_HEIGHT);
    const header = ROW_HEIGHT;
    const visibleTop = scroller.scrollTop;
    const visibleBottom = visibleTop + scroller.clientHeight - header;
    if (top < visibleTop || top + ROW_HEIGHT > visibleBottom) {
      scroller.scrollTop = Math.max(0, top - ROW_HEIGHT * 2);
    }
  }

  /** The two attributes the engine itself knows about get their own columns. */
  const columns = $derived.by(() => {
    const config = workspace.config;
    const wanted = [config.priorityAttribute, config.effortAttribute].filter(Boolean);
    const found = new Map<string, AttributeDto>();
    for (const type of Object.values(config.types)) {
      for (const attribute of type.attributes) {
        if (wanted.includes(attribute.name) && !found.has(attribute.name)) {
          found.set(attribute.name, attribute);
        }
      }
    }
    return [...found.values()];
  });

  const visibleColumns = $derived(columns.filter((c) => !hiddenColumns.has(c.name)));

  const assignees = $derived(nodesOfKind(workspace.nodes, 'resource'));
  const periods = $derived(nodesOfKind(workspace.nodes, 'period'));
  // The collection of the view: the templates in a registry view.
  const allIssues = $derived(
    workspace.nodeKind === 'template'
      ? nodesOfKind(workspace.nodes, 'template')
      : nodesOfKind(workspace.nodes, 'issue'),
  );
  const issueCount = $derived(allIssues.length);

  function sortBy(column: SortColumn): void {
    if (sortColumn === column) {
      sortDir = sortDir === 'asc' ? 'desc' : 'asc';
    } else {
      sortColumn = column;
      sortDir = 'asc';
    }
  }

  function sortIndicator(col: SortColumn): string {
    if (sortColumn !== col) return '';
    return sortDir === 'asc' ? ' ▴' : ' ▾';
  }

  function setFacet(dim: keyof FacetState, next: Set<string>): void {
    facet = { ...facet, [dim]: next };
  }

  /*
   * Status, assignee and period are properties of a piece of work. A template
   * is the shape of one, so the registry hides those three columns and the
   * filters over them rather than showing empty cells in every row.
   */
  const scheduling = $derived(workspace.mode !== 'templates');

  const facetStatuses = $derived(scheduling ? availableStatuses(workspace.config) : []);
  const facetTypes = $derived(availableTypes(workspace.config));
  const facetAssignees = $derived(scheduling ? availableAssignees(workspace.nodes) : []);
  // A board working as one queue draws no period anywhere, the table included.
  const periodColumn = $derived(scheduling && workspace.planning === 'periods');
  const facetPeriods = $derived(periodColumn ? availablePeriods(workspace.nodes) : []);
  const hasFacets = $derived(
    facetStatuses.length > 0 || facetTypes.length > 0 || facetAssignees.length > 0 || facetPeriods.length > 0,
  );
  const facetCount = $derived(
    facet.statuses.size + facet.types.size + facet.assignees.size + facet.periods.size,
  );

  /** The label of a value of the facet `dim`, for its chip. */
  function facetLabel(dim: keyof FacetState, value: string): string {
    if (dim === 'statuses') return workspace.config.statuses.find((s) => s.id === value)?.label ?? value;
    if (dim === 'types') return workspace.config.types[value]?.label ?? value;
    return workspace.nodes[value]?.title ?? value;
  }

  const FACET_NAMES: Record<keyof FacetState, string> = {
    statuses: 'Status',
    types: 'Type',
    assignees: 'Assignee',
    periods: 'Period',
  };
  const facetChips = $derived(
    (Object.keys(FACET_NAMES) as (keyof FacetState)[])
      .filter((dim) => facet[dim].size > 0)
      .map((dim) => ({
        dim,
        text: `${FACET_NAMES[dim]}: ${[...facet[dim]].map((value) => facetLabel(dim, value)).join(', ')}`,
      })),
  );

  const filterLabel = $derived(QUICK_FILTERS.find((choice) => choice.id === filter)?.label ?? 'All');

  /** True when the chip row has something to show. */
  const chipsShown = $derived(
    branchNode !== null || filter !== 'all' || faceted(facet) || included.size > 0,
  );

  function toggle(id: string): void {
    if (collapsed[id]) {
      delete collapsed[id];
    } else {
      collapsed[id] = true;
    }
  }

  function select(id: string, event: MouseEvent): void {
    if (event.shiftKey || event.ctrlKey || event.metaKey) host.toggle(id);
    else host.focus(id);
  }

  function toggleMembership(id: string, subtree: boolean): void {
    if (!subtree) {
      if (members.has(id)) host.removeMembers([id]);
      else host.addMembers([id]);
      return;
    }
    // The subtree box reads as "all of this branch", so a half-full branch
    // fills up rather than emptying — otherwise its own box would clear rows
    // it never showed as checked.
    const ids = subtreeIds(workspace.nodes, id, workspace.index);
    if (ids.every((entry) => members.has(entry))) host.removeMembers(ids);
    else host.addMembers(ids);
  }

  /**
   * What each row's subtree box shows, computed in one bottom-up pass — O(n)
   * instead of the previous O(n·depth) per-row walk with subtreeIds.
   */
  const subtrees = $derived(
    computeSubtreeMembership(workspace.nodes, new Set(members), workspace.index),
  );

  /**
   * What the header checkbox acts on: everything the filter matches, which with
   * no filter is the whole board — including branches that happen to be folded
   * here, because folding a row is a way of reading the list, not a way of
   * choosing issues. That is why it walks with every branch open instead of
   * reusing `rows`, which now stops at a fold. The walk takes the expansions
   * too, so the box acts on the rows that the list shows.
   */
  const narrowed = $derived(
    Boolean(search.trim()) || Boolean(matcher) || faceted(facet) || branchRoot !== null,
  );

  const listed = $derived(
    narrowed
      ? buildRows(
          workspace.nodes,
          {
            kind: workspace.nodeKind,
            search,
            keep: combined,
            isExpanded: () => true,
            root: branchRoot ?? undefined,
            include: included,
          },
          workspace.index,
        ).map((row) => row.node.id)
      : allIssues.map((issue) => issue.id),
  );

  const inView = $derived(listed.filter((id) => members.has(id)).length);

  function toggleAll(): void {
    if (inView === listed.length) host.removeMembers(listed);
    else host.addMembers(listed);
  }

  /**
   * Show the branch of `request.branch`: the document and all of its children.
   * The search, the quick filter, the facets and the expansions are cleared,
   * because each of them changes the rows of the branch. The list then
   * scrolls to `request.focus`.
   */
  function showBranch(request: BranchRequest): void {
    search = '';
    filter = 'all';
    facet = emptyFacet();
    expanded = new Set();
    branch = request.branch;
    delete collapsed[request.branch];
    void tick().then(() => reveal(request.focus));
  }

  /** Show the branch one level up, or the whole board from a top-level branch. */
  function branchUp(): void {
    const from = branchRoot;
    if (!from) return;
    const up = parentBranch(workspace.nodes, from);
    branch = up;
    if (up) delete collapsed[up];
    void tick().then(() => reveal(from));
  }

  /** Show the whole board again, and scroll to the selected row. */
  function clearBranch(): void {
    branch = null;
    const id = workspace.selection.primary;
    if (id) void tick().then(() => reveal(id));
  }

  /** **Expand in table**: add the subtree of `id` to the rows, and open its folds. */
  function expand(id: string): void {
    expanded = withExpansion(workspace.nodes, included, id, workspace.index);
    collapsed = unfoldFor(workspace.nodes, collapsed, id, workspace.index);
    void tick().then(() => reveal(id));
  }

  function removeExpansion(id: string): void {
    const next = new Set(expanded);
    next.delete(id);
    expanded = next;
  }

  /** Remove every filter of the chip row and the search. */
  function clearAll(): void {
    search = '';
    filter = 'all';
    facet = emptyFacet();
    expanded = new Set();
    clearBranch();
  }

  // -- toolbar menus ----------------------------------------------------------

  /** Open `entries` under the button that the event came from, as a dropdown. */
  function dropdown(event: MouseEvent, entries: MenuEntry[]): void {
    const box = (event.currentTarget as HTMLElement).getBoundingClientRect();
    shell.openMenuAt({ x: box.left, y: box.bottom + 2 }, entries);
  }

  function showMenu(event: MouseEvent): void {
    dropdown(
      event,
      QUICK_FILTERS.map((choice) => ({
        label: choice.label,
        hint: filter === choice.id ? '✓' : undefined,
        onSelect: () => (filter = choice.id),
      })),
    );
  }

  function foldMenu(event: MouseEvent): void {
    dropdown(event, [
      { heading: 'Show rows down to' },
      ...levels.map((level) => ({
        label: level.label,
        onSelect: () => (collapsed = foldToDepth(workspace.nodes, level.depth)),
      })),
      { separator: true },
      { label: 'Everything', hint: 'Open every row', onSelect: () => (collapsed = {}) },
    ]);
  }

  function columnsMenu(event: MouseEvent): void {
    dropdown(
      event,
      columns.map((column) => ({
        label: column.name.replace(/_/g, ' '),
        hint: hiddenColumns.has(column.name) ? undefined : '✓',
        onSelect: () => {
          const next = new Set(hiddenColumns);
          if (hiddenColumns.has(column.name)) next.delete(column.name);
          else next.add(column.name);
          hiddenColumns = next;
        },
      })),
    );
  }

  function rowMenu(id: string, event: MouseEvent): void {
    // Shift-clicking rows and then right-clicking one is how a bulk edit is
    // asked for here, so a right-click inside the selection leaves it alone —
    // exactly as it does on the canvas.
    if (!workspace.selection.has(id)) host.selectOnly(id);
    shell.openMenu(event, [
      ...expansionEntries({
        nodes: workspace.nodes,
        index: workspace.index,
        id,
        included,
        expand,
        collapse: removeExpansion,
      }),
      ...branchEntries({
        nodes: workspace.nodes,
        index: workspace.index,
        id,
        show: showBranch,
      }),
      ...host.rowMenu(id),
    ]);
  }

  /** Close the Filters panel on a press outside it and outside its button. */
  function onWindowPointerDown(event: PointerEvent): void {
    if (!filtersOpen) return;
    const target = event.target as Node;
    if (filtersPanel?.contains(target) || filtersButton?.contains(target)) return;
    filtersOpen = false;
  }
</script>

<svelte:window
  onpointerdown={onWindowPointerDown}
  onkeydown={(event) => {
    if (filtersOpen && event.key === 'Escape') filtersOpen = false;
  }}
/>

<div class="table-view">
  <div class="toolbar">
    <span class="search">
      <input
        type="text"
        bind:value={search}
        placeholder="Search title, id or type"
        aria-label="Search the list"
      />
      {#if search}
        <button type="button" class="clear-search" title="Clear the search" aria-label="Clear the search" onclick={() => (search = '')}>✕</button>
      {/if}
    </span>

    <button type="button" class="tool" class:on={filter !== 'all'} title="Quick filters" onclick={showMenu}>
      Show: {filterLabel} ▾
    </button>

    {#if hasFacets}
      <button
        type="button"
        class="tool"
        class:on={facetCount > 0}
        bind:this={filtersButton}
        aria-expanded={filtersOpen}
        title="Filter by status, type, assignee or period"
        onclick={() => (filtersOpen = !filtersOpen)}
      >
        Filters{facetCount ? ` (${facetCount})` : ''} ▾
      </button>
    {/if}

    <button type="button" class="tool" title="Fold the rows to a level of the hierarchy" onclick={foldMenu}>
      Fold ▾
    </button>

    {#if columns.length > 0}
      <button type="button" class="tool" title="Show or hide columns" onclick={columnsMenu}>
        Columns ▾
      </button>
    {/if}

    <span class="count" title="Rows in the list, of every {scheduling ? 'issue' : 'template'} on the board">
      {rows.length} of {issueCount}{#if inView}<span class="sep">·</span>{inView} in view{/if}
    </span>

    {#if host.popOut}
      <button
        type="button"
        class="tool icon"
        title="Open the list in its own window"
        aria-label="Open the list in its own window"
        onclick={() => host.popOut?.()}
      >⧉</button>
    {/if}

    {#if filtersOpen && hasFacets}
      <div class="filters-panel" bind:this={filtersPanel} role="dialog" aria-label="Filters">
        {#if facetStatuses.length > 0}
          <MultiSelect
            options={facetStatuses.map((s) => ({ value: s, label: facetLabel('statuses', s) }))}
            selected={facet.statuses}
            placeholder="Status"
            onchange={(next) => setFacet('statuses', next)}
          />
        {/if}
        {#if facetTypes.length > 0}
          <MultiSelect
            options={facetTypes.map((t) => ({ value: t, label: facetLabel('types', t) }))}
            selected={facet.types}
            placeholder="Type"
            onchange={(next) => setFacet('types', next)}
          />
        {/if}
        {#if facetAssignees.length > 0}
          <MultiSelect
            options={facetAssignees.map((a) => ({ value: a, label: facetLabel('assignees', a) }))}
            selected={facet.assignees}
            placeholder="Assignee"
            onchange={(next) => setFacet('assignees', next)}
          />
        {/if}
        {#if facetPeriods.length > 0}
          <MultiSelect
            options={facetPeriods.map((p) => ({ value: p, label: facetLabel('periods', p) }))}
            selected={facet.periods}
            placeholder="Period"
            onchange={(next) => setFacet('periods', next)}
          />
        {/if}
        <button type="button" class="tool" disabled={!faceted(facet)} onclick={() => (facet = emptyFacet())}>
          Clear filters
        </button>
      </div>
    {/if}
  </div>

  {#if chipsShown}
    <div class="chip-row" role="group" aria-label="Active filters">
      {#if branchNode}
        <span class="chip branch" title="The list shows only this branch">
          <span class="chip-label">Branch</span>
          <span class="chip-id">{branchNode.id}</span>
          <span class="chip-text">{branchNode.title}</span>
          <button
            type="button"
            title={branchNode.parentId ? 'Show the branch of the parent' : 'Show the whole board'}
            aria-label="Show the branch one level up"
            onclick={branchUp}
          >↑</button>
          <button type="button" title="Show the whole board" aria-label="Show the whole board" onclick={clearBranch}>✕</button>
        </span>
      {/if}
      {#if filter !== 'all'}
        <span class="chip">
          <span class="chip-text">{filterLabel}</span>
          <button type="button" title="Show every row" aria-label="Remove the quick filter" onclick={() => (filter = 'all')}>✕</button>
        </span>
      {/if}
      {#each facetChips as chip (chip.dim)}
        <span class="chip">
          <span class="chip-text">{chip.text}</span>
          <button type="button" title="Remove this filter" aria-label="Remove this filter" onclick={() => setFacet(chip.dim, new Set())}>✕</button>
        </span>
      {/each}
      {#each [...included] as id (id)}
        <span class="chip expansion" title="Expanded in the table: {id} and every row under it">
          <span class="chip-label">+</span>
          <span class="chip-id">{id}</span>
          <span class="chip-text">{workspace.nodes[id]?.title ?? ''}</span>
          <button type="button" title="Remove this expansion" aria-label="Remove the expansion of {id}" onclick={() => removeExpansion(id)}>✕</button>
        </span>
      {/each}
      <button type="button" class="clear-all" onclick={clearAll}>Clear all</button>
    </div>
  {/if}

  <div class="scroll" bind:this={scroller} bind:clientHeight={viewHeight} onscroll={onScroll}>
    <table>
      <thead>
        <tr>
          <th class="title sortable" onclick={() => sortBy('title')}>
            {scheduling ? 'Issue' : 'Template'}{sortIndicator('title')}
          </th>
          <th class="sortable" onclick={() => sortBy('type')}>
            Type{sortIndicator('type')}
          </th>
          {#if scheduling}
            <th class="sortable" onclick={() => sortBy('status')}>
              Status{sortIndicator('status')}
            </th>
            <th class="sortable" onclick={() => sortBy('assignee')}>
              Assignee{sortIndicator('assignee')}
            </th>
            {#if periodColumn}
              <th class="sortable" onclick={() => sortBy('period')}>
                Period{sortIndicator('period')}
              </th>
            {/if}
          {/if}
          {#each visibleColumns as column (column.name)}
            <th class="sortable" onclick={() => sortBy(column.name)}>
              {column.name.replace(/_/g, ' ')}{sortIndicator(column.name)}
            </th>
          {/each}
          <th
            class="sortable"
            title="In the view. Click to sort: what the canvas draws first, then what it hides"
            onclick={() => sortBy('canvas')}
          >
            <span class="member-head">
              <input
                type="checkbox"
                checked={listed.length > 0 && inView === listed.length}
                indeterminate={inView > 0 && inView < listed.length}
                disabled={!listed.length || !host.writable}
                title={inView === listed.length
                  ? 'Remove all from the canvas'
                  : `Add all ${listed.length} to the canvas`}
                aria-label="Add all listed issues to the canvas"
                onclick={(event) => event.stopPropagation()}
                onchange={toggleAll}
              />
              View{sortIndicator('canvas')}
            </span>
          </th>
          <th class="member" title="On the canvas with its children. The box adds or removes the issue and every child">Tree</th>
        </tr>
      </thead>
      <tbody>
        {#if slice.topPad > 0}
          <tr style="height: {slice.topPad}px" aria-hidden="true"></tr>
        {/if}
        {#each visibleRows as row (row.node.id)}
          <TableRow
            {row}
            config={workspace.config}
            columns={visibleColumns}
            {assignees}
            {periods}
            {scheduling}
            readonly={!host.writable}
            selected={workspace.selection.has(row.node.id)}
            inView={members.has(row.node.id)}
            canvasState={visibility.get(row.node.id) ?? 'absent'}
            subtreeInView={subtrees.get(row.node.id) ?? null}
            onselect={select}
            ontoggle={toggle}
            onedit={(id, patch) => host.edit(id, patch)}
            onattribute={(id, name, value) => host.edit(id, { attributes: { [name]: value } })}
            ontoggleMembership={toggleMembership}
            onopen={(id) => openIssueWindow(id, workspace.doc.id)}
            openHref={issueHash(row.node.id, workspace.doc.id)}
            oncontext={rowMenu}
          />
        {/each}
        {#if slice.bottomPad > 0}
          <tr style="height: {slice.bottomPad}px" aria-hidden="true"></tr>
        {/if}
      </tbody>
    </table>

    {#if !rows.length}
      <p class="empty">No issues match.</p>
    {/if}
  </div>
</div>

<style>
  /* Part of the list is on the canvas. Grey, so it does not read as ticked. */
  th input:indeterminate {
    accent-color: var(--ink-faint);
  }

  .table-view {
    position: relative;
    height: 100%;
    display: flex;
    flex-direction: column;
  }

  /*
   * The toolbar and the chip row do not scroll and the table does. The
   * scroll container starts below them, so `th` sticks to the top of the
   * scroll container whatever height the rows above it take.
   */
  .toolbar {
    position: relative;
    flex: none;
    display: flex;
    align-items: center;
    gap: var(--space-1);
    min-width: 0;
    padding: var(--space-1) var(--space-2);
    border-bottom: 1px solid var(--border);
    background: var(--surface-1);
  }

  .search {
    position: relative;
    flex: 0 1 18rem;
    min-width: 8rem;
    display: flex;
  }

  .search input {
    flex: 1;
    min-width: 0;
    padding: 0.2rem 1.5rem 0.2rem 0.5rem;
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
    background: var(--surface-0);
    font-size: var(--text-sm);
  }

  .clear-search {
    position: absolute;
    top: 50%;
    right: 0.2rem;
    transform: translateY(-50%);
    padding: 0 0.3rem;
    border: none;
    background: none;
    color: var(--ink-faint);
    font-size: var(--text-xs);
    line-height: 1.4;
  }

  .clear-search:hover {
    color: var(--ink);
  }

  .tool {
    flex: none;
    padding: 0.15rem 0.5rem;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--surface-1);
    color: var(--ink);
    font-size: var(--text-xs);
    white-space: nowrap;
  }

  .tool:hover:not(:disabled) {
    background: var(--surface-2);
  }

  .tool.on {
    border-color: var(--accent);
    background: var(--accent-soft);
    color: var(--accent);
    font-weight: 600;
  }

  .tool.icon {
    padding: 0.1rem 0.4rem;
    font-size: var(--text-sm);
    line-height: 1.2;
  }

  .count {
    margin-left: auto;
    overflow: hidden;
    color: var(--ink-muted);
    font-size: var(--text-xs);
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .count .sep {
    margin: 0 0.3rem;
  }

  .filters-panel {
    position: absolute;
    top: calc(100% + 2px);
    left: var(--space-2);
    z-index: 4;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-2);
    max-width: calc(100% - 2 * var(--space-2));
    padding: var(--space-2);
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
    background: var(--surface-1);
    box-shadow: var(--shadow-md);
  }

  .chip-row {
    flex: none;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-1);
    padding: 0.2rem var(--space-2);
    border-bottom: 1px solid var(--border);
    background: var(--surface-1);
  }

  .chip {
    display: inline-flex;
    align-items: center;
    gap: 0.25rem;
    max-width: 22rem;
    min-width: 0;
    padding: 0 0.1rem 0 0.45rem;
    border: 1px solid var(--accent);
    border-radius: 999px;
    background: var(--accent-soft);
    font-size: var(--text-xs);
    line-height: 1.5;
  }

  .chip-label {
    color: var(--ink-muted);
    font-weight: 600;
  }

  .chip-id {
    font-family: var(--font-mono);
    color: var(--ink-muted);
  }

  .chip-text {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .chip button {
    flex: none;
    padding: 0 0.3rem;
    border: none;
    border-radius: 999px;
    background: transparent;
    color: var(--ink-muted);
    font-size: var(--text-xs);
  }

  .chip button:hover {
    background: var(--surface-0);
    color: var(--ink);
  }

  .clear-all {
    margin-left: var(--space-1);
    padding: 0 0.3rem;
    border: none;
    background: none;
    color: var(--accent);
    font-size: var(--text-xs);
    text-decoration: underline;
  }

  .scroll {
    flex: 1;
    min-height: 0;
    overflow: auto;
  }

  th.member {
    text-align: center;
  }

  .member-head {
    display: inline-flex;
    align-items: center;
    gap: var(--space-1);
  }

  table {
    width: 100%;
    border-collapse: collapse;
    font-size: var(--text-sm);
  }

  th {
    position: sticky;
    top: 0;
    z-index: 1;
    padding: var(--space-1) var(--space-2);
    border-bottom: 1px solid var(--border);
    background: var(--surface-2);
    text-align: left;
    font-size: var(--text-xs);
    font-weight: 600;
    color: var(--ink-muted);
    text-transform: capitalize;
    white-space: nowrap;
  }

  .empty {
    padding: var(--space-5);
    text-align: center;
    color: var(--ink-muted);
  }
</style>
