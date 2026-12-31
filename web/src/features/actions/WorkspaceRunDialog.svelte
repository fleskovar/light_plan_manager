<script lang="ts">
  import type { ActionDto, ActionWorkspaceDto } from '$shared';
  import Button from '$lib/ui/Button.svelte';
  import Modal from '$lib/ui/Modal.svelte';

  /**
   * The question before the web app fires an action with `run_in: workspace`.
   * The server of `lpm ui` usually runs in the main checkout, and the work can
   * be in a git worktree. An action fires one time, so a run in the wrong
   * folder would use that run.
   */
  interface Props {
    issue: string;
    action: ActionDto;
    workspace: ActionWorkspaceDto;
    onconfirm: () => void;
    oncancel: () => void;
  }

  let { issue, action, workspace, onconfirm, oncancel }: Props = $props();
</script>

<Modal title="Run {action.id} in this folder?" size="sm" onclose={oncancel}>
  <p>The command of this action reads and writes the files of the folder where it runs. The action fires one time.</p>
  <dl>
    <dt>Folder</dt>
    <dd>{workspace.folder}</dd>
    <dt>Git branch</dt>
    <dd>{workspace.branch ?? 'none'}</dd>
    <dt>Command</dt>
    <dd>{action.run}</dd>
  </dl>
  <p>
    If the work of {issue} is in a different folder, cancel, and run
    <code>lpm actions run {issue} {action.id}</code> there.
  </p>
  {#snippet footer()}
    <Button onclick={oncancel}>Cancel</Button>
    <Button variant="primary" onclick={onconfirm}>Run in this folder</Button>
  {/snippet}
</Modal>

<style>
  dl {
    display: grid;
    grid-template-columns: max-content 1fr;
    gap: var(--space-1) var(--space-2);
    margin: var(--space-2) 0;
  }

  dt {
    color: var(--ink-muted);
  }

  dd {
    margin: 0;
    font-family: var(--font-mono);
    overflow-wrap: anywhere;
  }
</style>
