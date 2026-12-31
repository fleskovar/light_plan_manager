<script lang="ts">
  import { onDestroy, onMount, untrack } from 'svelte';
  import type { ActionDto, ActionInputDto, IssueActionsDto } from '$shared';
  import { isTempId } from '$shared';
  import { api } from '$lib/api/client.js';
  import { canvasWindow, openIssueWindow } from '$lib/app/issue-window.js';
  import Button from '$lib/ui/Button.svelte';
  import Markdown from '$lib/ui/Markdown.svelte';
  import Modal from '$lib/ui/Modal.svelte';
  import Notices from '$lib/ui/Notices.svelte';
  import TypeIcon from '$lib/ui/TypeIcon.svelte';
  import { Workspace, provideWorkspace } from '$lib/workspace/workspace.svelte.js';
  import ActionForm from '$features/actions/ActionForm.svelte';
  import { ActionsEditor } from '$features/actions/actions-editor.svelte.js';
  import WorkspaceRunDialog from '$features/actions/WorkspaceRunDialog.svelte';
  import { WorkspaceRun } from '$features/actions/workspace-run.svelte.js';
  import { STATE_LABELS, declaredAttributes, holdsActions, outcomeText } from '$features/actions/model.js';

  /**
   * The actions window: every action of one issue or template, and a form
   * that sets the trigger and the action of the selected one. The "Actions"
   * button of the issue window opens it (`openActionsWindow`).
   *
   * The left column lists the actions and a button for a new one. The right
   * column shows the state of the selected action, its form and its run log.
   * Each write goes straight to the server, like a comment. After a write,
   * the window tells the canvas and the issue window to read the board again,
   * so that their marks follow.
   */
  interface Props {
    nodeId: string;
    viewId: string;
  }

  let { nodeId, viewId }: Props = $props();

  const workspace = provideWorkspace(new Workspace());
  const editor = new ActionsEditor();
  /** The window with the canvas. It reads the board again after a write here. */
  const canvas = canvasWindow();

  let ready = $state(false);
  let failed = $state(false);
  let busy = $state(false);
  /** Set just before this window closes itself, after the reader confirmed. */
  let closing = false;

  onMount(() => {
    workspace.open(viewId).then(() => (ready = true)).catch(() => (failed = true));
  });

  onDestroy(() => workspace.dispose());

  const node = $derived(workspace.node(workspace.resolve(nodeId)));
  const holder = $derived(node && holdsActions(node) ? node : undefined);
  const type = $derived(node ? workspace.config.types[node.type] : undefined);
  const attributes = $derived(declaredAttributes(workspace.config));
  /** A template never fires its actions, so it offers no Run button. */
  const firing = $derived(holder?.kind === 'issue');
  const unsaved = $derived(holder ? isTempId(holder.id) : false);

  /**
   * A string that changes only when the id or an action state changes. The
   * poll of the workspace replaces the node every few seconds, and a read on
   * each new object would reload the window while somebody types.
   */
  const key = $derived(
    holder ? `${holder.id}|${holder.actions.map((action) => `${action.id}:${action.state}`).join(',')}` : '',
  );

  $effect(() => {
    void key;
    const target = untrack(() => holder?.id);
    if (!target || isTempId(target)) return;
    void api
      .issueActions(target)
      .then((result) => {
        if (target === untrack(() => holder?.id)) editor.receive(result);
      })
      .catch((error) => workspace.report(error));
  });

  $effect(() => {
    const dirty = editor.form.dirty;
    document.title = holder ? `${dirty ? '● ' : ''}Actions of ${holder.id} — light-plan` : `${nodeId} — light-plan`;
  });

  /** Tell the canvas and the issue window that the board changed. */
  function announce(): void {
    const message = { type: 'lpm:pushed', nodeId: holder?.id ?? nodeId };
    canvas?.postMessage(message, window.location.origin);
    if (window.opener && window.opener !== canvas) {
      (window.opener as Window).postMessage(message, window.location.origin);
    }
    void workspace.pull(true);
  }

  /** Run one write, and return its reply. Returns null when the server refused the write. */
  async function write<T>(work: () => Promise<T>, notice: string): Promise<T | null> {
    if (busy) return null;
    busy = true;
    try {
      const result = await work();
      workspace.notify('info', notice);
      announce();
      return result;
    } catch (error) {
      workspace.report(error);
      return null;
    } finally {
      busy = false;
    }
  }

  async function update(work: () => Promise<IssueActionsDto>, notice: string): Promise<void> {
    const data = await write(work, notice);
    if (data) editor.receive(data);
  }

  async function save(input: ActionInputDto): Promise<void> {
    if (!holder) return;
    const id = holder.id;
    const editing = editor.form.editing;
    const data = await write(
      () => (editing ? api.updateAction(id, { ...input, id: editing }) : api.addAction(id, input)),
      editing ? `Saved action ${editing}` : `Added action ${input.id} to ${id}`,
    );
    // A refused save keeps the form, with what the person typed.
    if (data) editor.saved(editing ?? input.id, data);
  }

  async function remove(action: ActionDto): Promise<void> {
    if (!holder) return;
    const id = holder.id;
    const data = await write(() => api.removeAction(id, action.id), `Removed ${action.id}`);
    if (data) editor.removed(data);
  }

  /** The Run buttons. An action that runs in the workspace asks for its folder first. */
  const asking = new WorkspaceRun({
    issue: () => holder?.id,
    folder: () => api.actionWorkspace(),
    run,
    onerror: (error) => workspace.report(error),
  });

  async function run(action: ActionDto, force: boolean): Promise<void> {
    if (!holder) return;
    const id = holder.id;
    const result = await write(() => api.runAction(id, action.id, force), `Ran ${action.id}`);
    if (!result) return;
    editor.receive(result.actions);
    editor.lastRuns = result.runs;
    const outcome = result.runs[0]?.outcome;
    workspace.notify(
      'info',
      outcome ? `${action.id}: ${outcomeText(outcome)}` : `${action.id} is not due`,
    );
  }

  // -- Unsaved changes ------------------------------------------------------

  /** The step that waits for the reader to confirm the loss of the form. */
  let pending = $state<(() => void) | null>(null);

  /** Run `proceed` now, or after the reader confirms when the form holds unsaved changes. */
  function guard(proceed: () => void): void {
    if (editor.form.dirty) pending = proceed;
    else proceed();
  }

  function discardAndProceed(): void {
    const proceed = pending;
    pending = null;
    editor.discard();
    proceed?.();
  }

  function closeWindow(): void {
    closing = true;
    window.close();
  }

  /** The browser asks before the window closes or reloads. */
  function onbeforeunload(event: BeforeUnloadEvent): void {
    if (!closing && editor.form.dirty) event.preventDefault();
  }

  const when = (iso: string): string => new Date(iso).toLocaleString();
  const selected = $derived(editor.selectedAction);
</script>

<svelte:window {onbeforeunload} />

{#if failed}
  <div class="center">
    <h1>Could not open “{viewId}”</h1>
    <p>Could not load the view for this issue.</p>
  </div>
{:else if !ready}
  <p class="center">Loading…</p>
{:else if !node}
  <div class="center">
    <h1>Issue “{nodeId}” not found</h1>
    <p>It may have been deleted or renamed.</p>
  </div>
{:else if !holder}
  <div class="center">
    <h1>{node.id} cannot hold actions</h1>
    <p>Issues of every type and registry templates hold actions. Periods, resources, squads and folders do not.</p>
  </div>
{:else}
  <div class="layout">
    <header class="topbar">
      <div class="identity">
        <span class="bolt" aria-hidden="true">⚡</span>
        <span class="heading">Actions of</span>
        <span class="icon"><TypeIcon type={holder.type} depth={holder.depth} size={16} /></span>
        <button type="button" class="id" title="Open the issue window" onclick={() => openIssueWindow(holder.id, viewId)}>
          {holder.id}
        </button>
        <span class="type-label">{type?.label ?? holder.type}</span>
        <span class="title" title={holder.title}>{holder.title}</span>
      </div>
      {#if window.opener}
        <button
          class="close"
          type="button"
          aria-label="Close this window"
          title="Close this window"
          onclick={() => guard(closeWindow)}
        >
          ✕
        </button>
      {/if}
    </header>

    {#if unsaved}
      <p class="center">Save this issue before you add actions to it.</p>
    {:else}
      <div class="columns">
        <nav class="list" aria-label="Actions">
          <div class="list-head">
            <h2>Actions <span class="count">{editor.actions.length}</span></h2>
            <Button size="sm" variant="primary" disabled={busy} onclick={() => guard(() => editor.startNew())}>
              + New action
            </Button>
          </div>
          {#each editor.data?.problems ?? [] as problem (problem)}
            <p class="problem">{problem}</p>
          {/each}
          <ul>
            {#each editor.actions as action (action.id)}
              <li>
                <button
                  type="button"
                  class="entry state-{action.state}"
                  class:current={action.id === editor.selected}
                  aria-current={action.id === editor.selected}
                  onclick={() => guard(() => editor.select(action.id))}
                >
                  <span class="entry-head">
                    <span class="bolt" aria-hidden="true">⚡</span>
                    <span class="entry-title">{action.title}</span>
                    <span class="chip">{action.mode}</span>
                  </span>
                  <span class="entry-state">{STATE_LABELS[action.state]}</span>
                  <span class="entry-trigger">Fires once, {action.trigger}.</span>
                </button>
              </li>
            {/each}
            {#if editor.creating}
              <li>
                <span class="entry current new">New action</span>
              </li>
            {/if}
          </ul>
          {#if !firing}
            <p class="hint">
              The actions of a template never fire. "lpm template apply" copies them onto each issue that it creates.
            </p>
          {/if}
        </nav>

        <main class="editor">
          {#if selected}
            <section class="status state-{selected.state}" aria-label="State">
              <header>
                <span class="state">{STATE_LABELS[selected.state]}</span>
                <span class="sources">
                  {#if selected.sources.length}
                    Reads
                    {#each selected.sources as source (source)}
                      <button
                        type="button"
                        class="ref"
                        class:met={selected.matched.includes(source)}
                        title={selected.matched.includes(source)
                          ? 'Meets the condition'
                          : 'Does not meet the condition yet'}
                        onclick={() => openIssueWindow(source, viewId)}>{source}</button
                      >
                    {/each}
                  {:else if firing}
                    No issue to read yet.
                  {/if}
                </span>
              </header>
              {#if selected.fired}
                <p class="fired">
                  Fired {when(selected.fired.at)}{selected.fired.by ? ` by ${selected.fired.by}` : ''}: {selected.fired
                    .result}{selected.fired.exitCode !== null ? `, exit ${selected.fired.exitCode}` : ''}
                </p>
              {/if}
              {#if selected.run && !selected.approved}
                <p class="warn">Nobody on this checkout approved this command. It does not run until somebody approves it.</p>
              {/if}
              {#each selected.problems as problem (problem)}
                <p class="problem">{problem}</p>
              {/each}
              <div class="buttons">
                {#if selected.state === 'approval' || (selected.run && !selected.approved)}
                  <Button
                    size="sm"
                    variant="primary"
                    disabled={busy}
                    onclick={() =>
                      update(() => api.approveAction(holder.id, selected.id), `Approved the command of ${selected.id}`)}
                  >
                    Approve command
                  </Button>
                {/if}
                {#if firing && selected.state === 'due'}
                  <Button size="sm" variant="primary" disabled={busy} onclick={() => asking.start(selected, false)}>Run now</Button>
                {:else if firing && !selected.fired && (selected.approved || !selected.run)}
                  <Button
                    size="sm"
                    disabled={busy}
                    title="Run it although the trigger does not hold"
                    onclick={() => asking.start(selected, true)}
                  >
                    Run anyway
                  </Button>
                {/if}
                {#if selected.fired}
                  <Button
                    size="sm"
                    disabled={busy}
                    title="Let the action fire again"
                    onclick={() => update(() => api.resetAction(holder.id, selected.id), `Reset ${selected.id}`)}
                  >
                    Reset
                  </Button>
                {/if}
                <Button size="sm" variant="danger" disabled={busy} onclick={() => remove(selected)}>Delete</Button>
              </div>
            </section>

            {#each editor.lastRuns as entry (entry.action)}
              {#if entry.output || entry.error || entry.prompt}
                <section class="run-result" aria-label="Last run">
                  <strong>{entry.action}: {entry.outcome}</strong>
                  {#if entry.error}<p class="problem">{entry.error}</p>{/if}
                  {#if entry.output}<pre class="output">{entry.output}</pre>{/if}
                  {#if entry.prompt && entry.outcome !== 'approval'}
                    <div class="prompt"><Markdown source={entry.prompt} placeholder="" /></div>
                  {/if}
                </section>
              {/if}
            {/each}
          {/if}

          {#if selected || editor.creating}
            <h2>{editor.creating ? 'New action' : `Edit ${selected?.id}`}</h2>
            <ActionForm
              form={editor.form}
              statuses={workspace.config.statuses}
              {attributes}
              {busy}
              cancelLabel={editor.creating && editor.actions.length ? 'Cancel' : 'Discard changes'}
              cancellable={editor.form.dirty || (editor.creating && editor.actions.length > 0)}
              onsave={(input) => void save(input)}
              oncancel={() => {
                if (editor.creating && editor.actions.length) editor.select(editor.actions[0]!.id);
                else editor.discard();
              }}
            />
          {/if}

          {#if editor.log.length}
            <h2>Run log</h2>
            <ol class="log">
              {#each editor.log as entry, index (index)}
                <li>
                  <header>
                    <span class="at">{when(entry.at)}</span>
                    <span class="result result-{entry.result}">{entry.result}</span>
                  </header>
                  <Markdown source={entry.text} placeholder="" />
                </li>
              {/each}
            </ol>
          {/if}
        </main>
      </div>
    {/if}
  </div>

  {#if asking.asked}
    <WorkspaceRunDialog
      issue={asking.asked.issue}
      action={asking.asked.action}
      workspace={asking.asked.workspace}
      oncancel={() => asking.cancel()}
      onconfirm={() => asking.confirm()}
    />
  {/if}

  {#if pending}
    <Modal title="Discard the changes to this action?" size="sm" onclose={() => (pending = null)}>
      <p>The form holds changes that the board does not hold yet. If you continue, you lose them.</p>
      {#snippet footer()}
        <Button onclick={() => (pending = null)}>Keep editing</Button>
        <Button variant="danger" onclick={discardAndProceed}>Discard changes</Button>
      {/snippet}
    </Modal>
  {/if}

  <Notices notices={workspace.notices} ondismiss={(id) => workspace.dismiss(id)} />
{/if}

<style>
  :global(html),
  :global(body) {
    background: var(--surface-0);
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
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-3);
    flex: none;
    padding: var(--space-2) var(--space-4);
    border-bottom: 1px solid var(--border);
    background: var(--surface-1);
  }

  .identity {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    min-width: 0;
  }

  .heading {
    color: var(--ink-muted);
    white-space: nowrap;
  }

  .icon {
    display: inline-flex;
    color: var(--ink-muted);
  }

  .id {
    padding: 0;
    border: none;
    background: none;
    color: var(--accent);
    font-family: var(--font-mono);
    font-weight: 600;
    font-size: var(--text-md);
    white-space: nowrap;
  }

  .type-label,
  .chip {
    padding: 0.05rem 0.4rem;
    border-radius: 999px;
    background: var(--surface-2);
    color: var(--ink-muted);
    font-size: var(--text-xs);
    white-space: nowrap;
  }

  .title {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-weight: 600;
  }

  .close {
    border: 1px solid transparent;
    border-radius: var(--radius-sm);
    background: none;
    color: var(--ink-muted);
    padding: 0.15rem 0.45rem;
  }

  .close:hover {
    border-color: var(--border);
    color: var(--ink);
  }

  .columns {
    flex: 1;
    min-height: 0;
    display: grid;
    grid-template-columns: minmax(16rem, 22rem) 1fr;
  }

  .list {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    min-height: 0;
    overflow-y: auto;
    padding: var(--space-3);
    border-right: 1px solid var(--border);
    background: var(--surface-1);
  }

  .list-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }

  h2 {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    margin: 0;
    font-size: var(--text-xs);
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: var(--ink-muted);
  }

  .editor h2 {
    margin-top: var(--space-2);
  }

  .count {
    padding: 0 0.4rem;
    border-radius: 999px;
    background: var(--surface-3);
    letter-spacing: 0;
  }

  .list ul {
    display: flex;
    flex-direction: column;
    gap: var(--space-1);
    margin: 0;
    padding: 0;
    list-style: none;
  }

  .entry {
    --state: var(--ink-faint);
    display: flex;
    flex-direction: column;
    gap: 0.15rem;
    width: 100%;
    padding: var(--space-2);
    border: 1px solid var(--border);
    border-left: 3px solid var(--state);
    border-radius: var(--radius-sm);
    background: var(--surface-0);
    color: var(--ink);
    text-align: left;
    font-size: var(--text-sm);
  }

  .entry.current {
    border-color: var(--accent);
    border-left-color: var(--state);
    background: var(--accent-soft);
  }

  .entry.new {
    --state: var(--accent);
    font-style: italic;
  }

  .entry-head {
    display: flex;
    align-items: baseline;
    gap: var(--space-2);
  }

  .entry-title {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-weight: 600;
  }

  .entry-state,
  .entry-trigger {
    color: var(--ink-muted);
    font-size: var(--text-xs);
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

  .bolt {
    color: var(--state, var(--accent));
  }

  .editor {
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
    min-height: 0;
    overflow-y: auto;
    padding: var(--space-3) var(--space-4) var(--space-6);
  }

  .status {
    --state: var(--ink-faint);
    padding: var(--space-2) var(--space-3);
    border: 1px solid var(--border);
    border-left: 3px solid var(--state);
    border-radius: var(--radius-sm);
    background: var(--surface-1);
    font-size: var(--text-sm);
  }

  .status header {
    display: flex;
    align-items: baseline;
    flex-wrap: wrap;
    gap: var(--space-2);
  }

  .state {
    padding: 0 0.4rem;
    border-radius: 999px;
    background: color-mix(in srgb, var(--state) 18%, var(--surface-0));
    font-size: var(--text-xs);
    font-weight: 600;
  }

  .sources {
    display: inline-flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: var(--space-1);
    color: var(--ink-muted);
    font-size: var(--text-xs);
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

  .fired,
  .warn,
  .problem,
  .hint {
    margin: var(--space-1) 0 0;
    font-size: var(--text-xs);
  }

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

  .buttons {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-1);
    margin-top: var(--space-2);
  }

  .run-result {
    padding: var(--space-2);
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--surface-1);
    font-size: var(--text-sm);
  }

  .output {
    max-height: 14rem;
    overflow: auto;
    margin: var(--space-1) 0 0;
    padding: var(--space-1) var(--space-2);
    border-radius: var(--radius-sm);
    background: var(--surface-2);
    font-family: var(--font-mono);
    font-size: var(--text-xs);
    white-space: pre-wrap;
    word-break: break-word;
  }

  .prompt {
    margin-top: var(--space-1);
    padding: var(--space-1) var(--space-2);
    border-left: 2px solid var(--accent);
    background: var(--surface-0);
  }

  .log {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    margin: 0;
    padding: 0;
    list-style: none;
  }

  .log li {
    padding: var(--space-2);
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--surface-1);
    font-size: var(--text-xs);
  }

  .log header {
    display: flex;
    gap: var(--space-2);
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

  .center {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: var(--space-3);
    height: 100%;
    min-height: 50vh;
    margin: 0;
    color: var(--ink-muted);
    text-align: center;
  }

  .center h1 {
    margin: 0;
    font-size: var(--text-lg);
    color: var(--ink);
  }

  @media (max-width: 720px) {
    .columns {
      grid-template-columns: 1fr;
      overflow-y: auto;
    }

    .list {
      border-right: none;
      border-bottom: 1px solid var(--border);
      overflow: visible;
    }

    .editor {
      overflow: visible;
    }
  }
</style>
