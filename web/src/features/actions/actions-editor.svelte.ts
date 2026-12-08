import type { ActionDto, ActionLogEntryDto, ActionRunDto, IssueActionsDto } from '$shared';
import { ActionFormState } from './action-form.svelte.js';

/**
 * The state of the actions window (`ActionsWindow.svelte`): the actions of
 * one issue or template, which one the form edits, and the runs of the last
 * Run press.
 *
 * The window lists every action on the left and edits one on the right. The
 * selection is an action id, or "new" for an action that the form creates.
 * The component sends each write to the server and gives the reply to
 * `receive`. A component that switches the selection asks `form.dirty` first,
 * because `select` and `startNew` replace the form.
 */
export class ActionsEditor {
  /** The file as the server returned it last. Null before the first read. */
  data = $state<IssueActionsDto | null>(null);
  /** The id of the action that the form edits. Null while `creating` or while nothing is selected. */
  selected = $state<string | null>(null);
  /** True while the form creates a new action. */
  creating = $state(false);
  /** The runs of the last Run press, with their prompts and output. */
  lastRuns = $state<ActionRunDto[]>([]);
  readonly form = new ActionFormState();

  get actions(): ActionDto[] {
    return this.data?.actions ?? [];
  }

  get selectedAction(): ActionDto | null {
    return this.actions.find((action) => action.id === this.selected) ?? null;
  }

  /** The run log of the selected action, newest first. Empty for a new action. */
  get log(): ActionLogEntryDto[] {
    const id = this.selected;
    if (!this.data || id === null) return [];
    return this.data.log.filter((entry) => entry.action === id).reverse();
  }

  /**
   * Take a reply of the server. The selection stays on its action when the
   * action still exists. The form follows the new definition unless it holds
   * unsaved changes, or `reload` asks for the new definition in any case.
   * With nothing selected, the first action is selected. A holder without
   * actions opens the form for a new one.
   */
  receive(data: IssueActionsDto, options: { reload?: boolean } = {}): void {
    this.data = data;
    if (this.creating) return;
    const kept = this.selectedAction;
    if (kept) {
      if (options.reload || !this.form.dirty) this.form.load(kept);
      return;
    }
    const first = data.actions[0];
    if (first) this.select(first.id);
    else this.startNew();
  }

  /** Edit the action `id` in the form. The unsaved changes of the form are lost. */
  select(id: string): void {
    const action = this.actions.find((entry) => entry.id === id);
    if (!action) return;
    this.creating = false;
    this.selected = id;
    this.lastRuns = [];
    this.form.load(action);
  }

  /** Empty the form for a new action. The unsaved changes of the form are lost. */
  startNew(): void {
    this.creating = true;
    this.selected = null;
    this.lastRuns = [];
    this.form.load();
  }

  /** Put the form back to the selected action, or empty it again for a new one. */
  discard(): void {
    const action = this.selectedAction;
    if (action) this.form.load(action);
    else this.form.load();
  }

  /** Take the reply to a save of the action `id`, and select that action. */
  saved(id: string, data: IssueActionsDto): void {
    this.creating = false;
    this.selected = id;
    this.receive(data, { reload: true });
  }

  /** Take the reply to the removal of the selected action, and select the first action that is left. */
  removed(data: IssueActionsDto): void {
    this.creating = false;
    this.selected = null;
    this.lastRuns = [];
    this.receive(data);
  }
}
