<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import { Shell, provideShell } from '$lib/app/shell.svelte.js';
  import ContextMenu from '$lib/ui/menu/ContextMenu.svelte';
  import Notices from '$lib/ui/Notices.svelte';
  import { Workspace, provideWorkspace } from '$lib/workspace/workspace.svelte.js';
  import { ListLink, forgetQueue } from '$features/drawer/table/link.svelte.js';
  import TableView from '$features/drawer/table/TableView.svelte';

  /**
   * The list window: the table of the drawer for one view, in a browser
   * window of its own. The pop-out button of the table opens it
   * (`openListWindow`).
   *
   * The window reads the board with a workspace of its own. With `autoSave`
   * off and no call to `record`, that workspace writes nothing. Each
   * selection, edit and change of membership goes to the canvas window of the
   * same view through `ListLink`. While no canvas window answers, the list is
   * read-only and a banner says so.
   */
  interface Props {
    viewId: string;
  }

  let { viewId }: Props = $props();

  const workspace = provideWorkspace(new Workspace({ autoSave: () => false }));
  const shell = provideShell(new Shell());
  // App.svelte keys this component on the view id, so one read of the prop is correct.
  // svelte-ignore state_referenced_locally
  const link = new ListLink(workspace, viewId);

  let ready = $state(false);
  let failed = $state(false);

  onMount(() => {
    workspace
      .open(viewId)
      .then(async () => {
        await forgetQueue(workspace);
        ready = true;
      })
      .catch(() => (failed = true));
  });

  onDestroy(() => {
    link.dispose();
    workspace.dispose();
  });

  $effect(() => {
    document.title = ready ? `List of ${workspace.doc.name} — light-plan` : 'List — light-plan';
  });
</script>

<div class="layout">
  {#if failed}
    <p class="center">Could not open the view “{viewId}”.</p>
  {:else if !ready}
    <p class="center">Loading the board…</p>
  {:else}
    <header class="topbar">
      <span class="heading">List</span>
      <strong class="name">{workspace.doc.name}</strong>
      <span class="state" class:offline={!link.writable}>
        {link.writable ? 'Connected to the canvas' : 'No canvas window'}
      </span>
    </header>
    {#if !link.writable}
      <p class="banner">
        No window shows the canvas of this view. The list is read-only. Open the view in
        the main window to select and edit from this list.
      </p>
    {/if}
    <div class="table">
      <TableView host={link} />
    </div>
  {/if}
</div>

{#if shell.menu}
  <ContextMenu anchor={shell.menu.anchor} entries={shell.menu.entries} onclose={() => shell.closeMenu()} />
{/if}

<Notices notices={workspace.notices} ondismiss={(id) => workspace.dismiss(id)} />

<style>
  :global(html),
  :global(body) {
    background: var(--surface-1);
  }

  :global(body) {
    margin: 0;
  }

  .layout {
    display: flex;
    flex-direction: column;
    height: 100vh;
  }

  .topbar {
    flex: none;
    display: flex;
    align-items: center;
    gap: var(--space-2);
    padding: var(--space-1) var(--space-3);
    border-bottom: 1px solid var(--border);
    background: var(--surface-1);
    font-size: var(--text-sm);
  }

  .heading {
    color: var(--ink-muted);
  }

  .name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .state {
    margin-left: auto;
    color: var(--ink-muted);
    font-size: var(--text-xs);
    white-space: nowrap;
  }

  .state.offline {
    color: var(--danger);
  }

  .banner {
    flex: none;
    margin: 0;
    padding: var(--space-1) var(--space-3);
    border-bottom: 1px solid var(--border);
    background: var(--surface-2);
    color: var(--ink-muted);
    font-size: var(--text-xs);
  }

  .table {
    flex: 1;
    min-height: 0;
  }

  .center {
    display: flex;
    flex: 1;
    align-items: center;
    justify-content: center;
    margin: 0;
    color: var(--ink-muted);
  }
</style>
