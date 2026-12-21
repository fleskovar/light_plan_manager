<script lang="ts">
  import { ViewportPortal } from '@xyflow/svelte';
  import type { NodeDto } from '$shared';
  import TypeIcon from '$lib/ui/TypeIcon.svelte';
  import { NODE_HEIGHT, NODE_WIDTH } from './model.js';

  /**
   * The ghost of a document that the canvas does not draw. @see ./ghost.ts
   *
   * The card is drawn in the viewport layer of SvelteFlow, like the card of a
   * new item, so `position` is in canvas coordinates. A click on the card
   * does not reach the pane, because a click on the pane clears the
   * selection, and the selection keeps the ghost on screen.
   */
  interface Props {
    node: NodeDto;
    typeLabel: string;
    position: { x: number; y: number };
    /** Why the canvas does not draw the document. */
    reason: string;
    /** Add the document to the view, open each fold above it and select it. */
    onshow: () => void;
    /** Open the issue window of the document. */
    onopen: () => void;
  }

  let { node, typeLabel, position, reason, onshow, onopen }: Props = $props();
</script>

<ViewportPortal target="front">
  <div
    class="ghost nodrag nopan nowheel"
    style="transform: translate({position.x}px, {position.y}px); width: {NODE_WIDTH}px; min-height: {NODE_HEIGHT}px;"
    role="presentation"
    title="{node.id} is hidden on the canvas"
    onclick={(event) => event.stopPropagation()}
    ondblclick={(event) => event.stopPropagation()}
  >
    <div class="head">
      <span class="icon"><TypeIcon type={node.type} depth={node.depth} /></span>
      <span class="id">{node.id}</span>
      <span class="type">{typeLabel}</span>
      <span class="hidden-tag">Hidden</span>
    </div>
    <div class="title">{node.title}</div>
    <div class="reason">{reason}</div>
    <div class="actions">
      <button type="button" onclick={onshow}>Show on the canvas</button>
      <button type="button" onclick={onopen} title="Open {node.id} in its own window">Open ↗</button>
    </div>
  </div>
</ViewportPortal>

<style>
  .ghost {
    position: absolute;
    top: 0;
    left: 0;
    /* Above every node, or a node that the card overlaps hides it. SvelteFlow
       gives a node its level as z-index, and adds 1000 to a selected one. The
       layer of this card has none. The value counts inside the viewport only,
       so the card stays below the toolbar and the search list. */
    z-index: 2000;
    display: flex;
    flex-direction: column;
    gap: 0.2rem;
    padding: var(--space-2);
    border: 2px dashed var(--accent);
    border-radius: var(--radius-md);
    /* Opaque, so the node below does not show through the text. */
    background: var(--surface-1);
    box-shadow: var(--shadow-lg);
    pointer-events: all;
    animation: ghost-in 0.25s ease-out;
  }

  @keyframes ghost-in {
    from {
      opacity: 0;
    }
  }

  .head {
    display: flex;
    align-items: center;
    gap: 0.35rem;
    font-size: var(--text-xs);
    color: var(--ink-muted);
  }

  .icon {
    display: inline-flex;
  }

  .id {
    font-family: var(--font-mono);
  }

  .hidden-tag {
    margin-left: auto;
    padding: 0 0.35rem;
    border-radius: 999px;
    background: var(--accent-soft);
    color: var(--accent);
    font-weight: 600;
  }

  .title {
    color: var(--ink);
    font-size: var(--text-sm);
    font-style: italic;
    overflow-wrap: anywhere;
  }

  .reason {
    color: var(--ink-faint);
    font-size: var(--text-xs);
  }

  .actions {
    display: flex;
    gap: var(--space-1);
    margin-top: auto;
  }

  .actions button {
    padding: 0.1rem 0.45rem;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--surface-1);
    font-size: var(--text-xs);
  }

  .actions button:hover {
    background: var(--surface-2);
  }
</style>
