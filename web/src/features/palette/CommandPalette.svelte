<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import { openIssueWindow } from '$lib/app/issue-window.js';
  import { holdOverlay } from '$lib/ui/overlays.js';
  import { searchHits } from '$features/canvas/search.js';
  import { workspaceVisibility } from '$features/canvas/visibility.js';
  import { useMenuBarContext } from '$features/commandbar/context.js';
  import { useRemoteState } from '$features/drawer/remote/remote.svelte.js';
  import { paletteCommands } from './commands.js';
  import { paletteResults, type PaletteResult } from './results.js';

  /**
   * The command bar, which the key Space opens over the board.
   *
   * The reader types the name of a command, or the id or the title of a ticket.
   * `commands.ts` builds the commands from the menus, and `results.ts` orders
   * the lines. This component holds the field, the marked line and the keys.
   *
   * A pick on a ticket selects it and moves the canvas to it. A ticket that the
   * canvas does not draw shows as its ghost, so the pick writes nothing to the
   * view. With Ctrl, the pick opens the issue window instead.
   */
  interface Props {
    /** Lay the graph out again. `Workspace.svelte` passes the function of the canvas. */
    arrange: () => void;
    onclose: () => void;
  }

  let { arrange, onclose }: Props = $props();

  const bar = useMenuBarContext(() => arrange());
  const { workspace, shell } = bar;
  const remote = useRemoteState();

  // Built once: the list must not change under the reader while a background
  // pull replaces the board.
  const commands = untrack(() => paletteCommands(bar, { workspace, shell, remote }));

  let text = $state('');
  let marked = $state(0);
  let field = $state<HTMLInputElement | null>(null);
  let list = $state<HTMLUListElement | null>(null);

  const visibility = $derived(workspaceVisibility(workspace));
  const results = $derived(
    paletteResults(text, commands, (query) =>
      searchHits({
        nodes: workspace.nodes,
        config: workspace.config,
        kind: workspace.nodeKind,
        visibility,
        query,
      }),
    ),
  );

  onMount(holdOverlay);
  onMount(() => {
    const before = document.activeElement;
    field?.focus();
    // A command can open a dialog that takes the focus, so the focus goes back
    // only when nothing else holds it.
    return () => {
      if (before instanceof HTMLElement && document.activeElement === document.body) {
        before.focus({ preventScroll: true });
      }
    };
  });

  function mark(next: number): void {
    if (!results.length) return;
    marked = (next + results.length) % results.length;
    list?.querySelector(`#palette-${marked}`)?.scrollIntoView({ block: 'nearest' });
  }

  /** Close first, so a command that asks a question opens its dialog over the board. */
  function pick(result: PaletteResult | undefined, inWindow: boolean): void {
    if (!result) return;
    onclose();
    if (result.kind === 'command') result.command.run();
    else if (inWindow) openIssueWindow(result.hit.id, workspace.doc.id);
    else workspace.selection.focus(result.hit.id);
  }

  function onkeydown(event: KeyboardEvent): void {
    // The canvas and the shortcuts listen on the window. No key typed here is for them.
    event.stopPropagation();
    if (event.isComposing) return;
    if (event.key === 'ArrowDown') mark(marked + 1);
    else if (event.key === 'ArrowUp') mark(marked - 1);
    else if (event.key === 'Enter') pick(results[marked], event.ctrlKey || event.metaKey);
    else if (event.key === 'Escape') onclose();
    // Tab would move the focus to the board behind the command bar.
    else if (event.key !== 'Tab') return;
    event.preventDefault();
  }
</script>

<div
  class="scrim"
  role="presentation"
  onpointerdown={(event) => event.target === event.currentTarget && onclose()}
>
  <div class="palette" role="dialog" aria-modal="true" aria-label="Command bar">
    <input
      bind:this={field}
      bind:value={text}
      oninput={() => {
        marked = 0;
        if (list) list.scrollTop = 0;
      }}
      {onkeydown}
      type="text"
      autocomplete="off"
      spellcheck="false"
      placeholder="Type a command, or the id or title of a ticket"
      role="combobox"
      aria-label="Command or ticket"
      aria-autocomplete="list"
      aria-expanded="true"
      aria-controls="palette-results"
      aria-activedescendant={results[marked] ? `palette-${marked}` : undefined}
    />

    <ul id="palette-results" class="results" role="listbox" aria-label="Results" bind:this={list}>
      {#each results as result, index (index)}
        {#if result.kind !== results[index - 1]?.kind}
          <li class="heading" role="presentation">{result.kind === 'ticket' ? 'Tickets' : 'Commands'}</li>
        {/if}
        <!-- The keys belong to the field, which keeps the focus. -->
        <!-- svelte-ignore a11y_click_events_have_key_events -->
        <li
          id="palette-{index}"
          class="result"
          class:marked={index === marked}
          class:danger={result.kind === 'command' && result.command.danger}
          role="option"
          aria-selected={index === marked}
          onmousedown={(event) => event.preventDefault()}
          onmousemove={() => (marked = index)}
          onclick={(event) => pick(result, event.ctrlKey || event.metaKey)}
        >
          {#if result.kind === 'ticket'}
            <span class="id">{result.hit.id}</span>
            <span class="label">{result.hit.title}</span>
            <span class="hint">{result.hit.typeLabel}</span>
          {:else}
            <span class="group">{result.command.group}</span>
            <span class="label">{result.command.label}</span>
            {#if result.command.hint}<span class="hint">{result.command.hint}</span>{/if}
          {/if}
        </li>
      {:else}
        <li class="none" role="presentation">No command and no ticket matches.</li>
      {/each}
    </ul>

    <p class="keys">
      <kbd>Enter</kbd> runs a command or goes to a ticket · <kbd>Ctrl+Enter</kbd> opens the ticket in its
      own window · <kbd>&gt;</kbd> shows commands only
    </p>
  </div>
</div>

<style>
  .scrim {
    position: fixed;
    inset: 0;
    z-index: 60;
    display: flex;
    justify-content: center;
    align-items: flex-start;
    padding: 12vh var(--space-5) var(--space-5);
    background: rgb(0 0 0 / 0.25);
  }

  .palette {
    display: flex;
    flex-direction: column;
    width: 100%;
    max-width: 40rem;
    max-height: 60vh;
    overflow: hidden;
    border: 1px solid var(--border);
    border-radius: var(--radius-lg);
    background: var(--surface-1);
    box-shadow: var(--shadow-lg);
  }

  input {
    flex: none;
    padding: var(--space-3) var(--space-4);
    border: none;
    border-bottom: 1px solid var(--border);
    outline: none;
    background: none;
    color: var(--ink);
    font-size: var(--text-lg);
  }

  .results {
    flex: 1;
    min-height: 0;
    margin: 0;
    padding: var(--space-1);
    overflow-y: auto;
    list-style: none;
  }

  .heading {
    padding: var(--space-2) var(--space-2) var(--space-1);
    color: var(--ink-faint);
    font-size: var(--text-xs);
    font-weight: 700;
  }

  .result {
    display: flex;
    align-items: baseline;
    gap: var(--space-2);
    padding: 0.35rem var(--space-2);
    border-radius: var(--radius-sm);
    font-size: var(--text-sm);
    cursor: pointer;
  }

  .result.marked {
    background: var(--accent-soft);
  }

  .danger .label {
    color: var(--danger);
  }

  .id,
  .group {
    flex: none;
    min-width: 4rem;
    color: var(--ink-muted);
    font-size: var(--text-xs);
  }

  .id {
    font-family: var(--font-mono);
  }

  .label {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .hint {
    flex: none;
    color: var(--ink-faint);
    font-size: var(--text-xs);
  }

  .none {
    padding: var(--space-3) var(--space-2);
    color: var(--ink-muted);
    font-size: var(--text-sm);
  }

  .keys {
    flex: none;
    margin: 0;
    padding: var(--space-2) var(--space-3);
    border-top: 1px solid var(--border);
    color: var(--ink-faint);
    font-size: var(--text-xs);
  }

  kbd {
    padding: 0 0.3rem;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--surface-2);
    font-family: var(--font-mono);
  }
</style>
