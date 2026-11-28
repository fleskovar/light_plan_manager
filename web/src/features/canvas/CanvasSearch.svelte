<script lang="ts">
  import { PICK_NOTE, type SearchHit } from './search.js';

  /**
   * The quick search field of the canvas.
   *
   * Presentational: the canvas computes the hits from `query` with
   * `searchHits` and receives each pick through `onpick`. The list of hits
   * opens below the field while the field has the focus and holds text.
   *
   * Keys in the field: ↓ and ↑ move through the hits, Enter picks the marked
   * hit (the first one when none is marked), and Esc clears the field and
   * leaves it.
   */
  interface Props {
    query: string;
    hits: SearchHit[];
    onpick: (id: string) => void;
    /** Set by the component: puts the keyboard focus in the field. The key / calls it. */
    focus?: () => void;
  }

  let { query = $bindable(''), hits, onpick, focus = $bindable(() => {}) }: Props = $props();

  let field = $state<HTMLInputElement | null>(null);
  let open = $state(false);
  let marked = $state(0);

  focus = () => {
    field?.focus();
    field?.select();
  };

  const listId = `canvas-search-${Math.random().toString(36).slice(2, 8)}`;
  const showList = $derived(open && query.trim() !== '');

  // A new query marks the first hit again.
  $effect(() => {
    query;
    marked = 0;
  });

  function pick(hit: SearchHit | undefined): void {
    if (!hit) return;
    open = false;
    field?.blur();
    onpick(hit.id);
  }

  function onkeydown(event: KeyboardEvent): void {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      open = true;
      if (hits.length) marked = (marked + 1) % hits.length;
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (hits.length) marked = (marked - 1 + hits.length) % hits.length;
    } else if (event.key === 'Enter') {
      event.preventDefault();
      pick(hits[marked] ?? hits[0]);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      query = '';
      open = false;
      field?.blur();
    }
  }
</script>

<div class="search">
  <input
    bind:this={field}
    bind:value={query}
    type="search"
    placeholder="Find an id or a title  /"
    aria-label="Find an item on the canvas"
    role="combobox"
    aria-autocomplete="list"
    aria-expanded={showList}
    aria-controls={listId}
    aria-activedescendant={showList && hits[marked] ? `${listId}-${marked}` : undefined}
    onfocus={() => (open = true)}
    onblur={() => (open = false)}
    oninput={() => (open = true)}
    {onkeydown}
  />

  {#if showList}
    <ul id={listId} class="hits" role="listbox" aria-label="Matching items">
      {#each hits as hit, index (hit.id)}
        {@const note = PICK_NOTE[hit.state]}
        <!-- The keys of the list belong to the field: the field keeps the
             focus, and aria-activedescendant names the marked option. -->
        <!-- svelte-ignore a11y_click_events_have_key_events -->
        <li
          id="{listId}-{index}"
          role="option"
          aria-selected={index === marked}
          class:marked={index === marked}
          onmousedown={(event) => event.preventDefault()}
          onclick={() => pick(hit)}
          onmouseenter={() => (marked = index)}
        >
          <span class="id">{hit.id}</span>
          <span class="title">{hit.title}</span>
          <span class="type">{hit.typeLabel}</span>
          {#if note}<span class="note">{note}</span>{/if}
        </li>
      {:else}
        <li class="none" role="presentation">No item matches.</li>
      {/each}
    </ul>
  {/if}
</div>

<style>
  .search {
    position: relative;
    width: 17rem;
  }

  input {
    width: 100%;
    padding: 0.25rem 0.5rem;
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
    background: var(--surface-1);
    box-shadow: var(--shadow-sm);
    font-size: var(--text-sm);
  }

  input:focus {
    border-color: var(--accent);
    outline: none;
  }

  .hits {
    position: absolute;
    top: calc(100% + 4px);
    right: 0;
    z-index: 20;
    width: 24rem;
    max-width: 80vw;
    max-height: 20rem;
    margin: 0;
    padding: var(--space-1);
    overflow-y: auto;
    list-style: none;
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
    background: var(--surface-1);
    box-shadow: var(--shadow-md, var(--shadow-sm));
  }

  li {
    display: flex;
    align-items: baseline;
    gap: var(--space-2);
    padding: 0.3rem var(--space-2);
    border-radius: var(--radius-sm);
    font-size: var(--text-sm);
    cursor: pointer;
  }

  li.marked {
    background: var(--accent-soft);
  }

  li.none {
    color: var(--ink-muted);
    cursor: default;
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

  .type,
  .note {
    flex: none;
    font-size: var(--text-xs);
    color: var(--ink-faint);
  }

  .note {
    padding: 0 0.35rem;
    border-radius: 999px;
    background: var(--surface-2);
  }
</style>
