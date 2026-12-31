import type { ActionDto, ActionWorkspaceDto } from '$shared';
import { asksForFolder } from './model.js';

/** A run that waits for the person to accept the folder of the server. */
export interface WorkspaceRunRequest {
  issue: string;
  action: ActionDto;
  force: boolean;
  workspace: ActionWorkspaceDto;
}

interface WorkspaceRunDeps {
  /** The id of the issue on the screen, or undefined when there is none. */
  issue: () => string | undefined;
  /** Read the folder where the server runs the command. */
  folder: () => Promise<ActionWorkspaceDto>;
  run: (action: ActionDto, force: boolean) => Promise<void>;
  onerror: (error: unknown) => void;
}

/**
 * The Run buttons of the actions section and of the actions window. An action
 * with `run_in: workspace` fires only after the person accepts the folder.
 * `WorkspaceRunDialog` shows the question while `asked` is not null.
 */
export class WorkspaceRun {
  asked = $state.raw<WorkspaceRunRequest | null>(null);

  constructor(private readonly deps: WorkspaceRunDeps) {}

  /** Run an action, or first ask when its command runs in the workspace. */
  async start(action: ActionDto, force: boolean): Promise<void> {
    if (!asksForFolder(action)) return this.deps.run(action, force);
    const issue = this.deps.issue();
    if (!issue) return;
    try {
      const workspace = await this.deps.folder();
      // The person can select a different issue while the server answers.
      if (issue === this.deps.issue()) this.asked = { issue, action, force, workspace };
    } catch (error) {
      this.deps.onerror(error);
    }
  }

  /** Close the question and fire nothing. */
  cancel(): void {
    this.asked = null;
  }

  /** Close the question and fire its action. */
  async confirm(): Promise<void> {
    const request = this.asked;
    this.asked = null;
    if (request) await this.deps.run(request.action, request.force);
  }
}
