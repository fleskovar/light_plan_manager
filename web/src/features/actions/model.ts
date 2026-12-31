import type {
  ActionBadgeDto,
  ActionDto,
  ActionOutcome,
  ActionRunDto,
  ActionState,
  ActionTriggerRefDto,
  BoardActionDto,
  ConfigDto,
  IssueDto,
  NodeDto,
  TemplateDto,
} from '$shared';

/**
 * What an issue card and the panel say about actions. Pure, so the web tests
 * cover it without a component.
 *
 * A card shows up to two marks. The action mark (⚡) says that the issue holds
 * actions, and its tone is the state that needs attention first. The trigger
 * mark (↯) says that a change to this issue can fire an action of another
 * issue.
 */

/** The order in which a state asks for attention: the first one present gives the mark its tone. */
const ATTENTION: readonly ActionState[] = ['failed', 'approval', 'due', 'running', 'waiting', 'done'];

export const STATE_LABELS: Record<ActionState, string> = {
  waiting: 'Waiting',
  due: 'Due',
  approval: 'Needs approval',
  running: 'Running',
  done: 'Done',
  failed: 'Failed',
};

export interface ActionMark {
  count: number;
  /** The state that the mark is coloured with. */
  tone: ActionState;
  /** One line per action, for the tooltip. */
  title: string;
}

export function actionMark(actions: readonly ActionBadgeDto[]): ActionMark | null {
  if (!actions.length) return null;
  const tone = ATTENTION.find((state) => actions.some((action) => action.state === state)) ?? 'waiting';
  const lines = actions.map((action) => `${action.title} (${action.mode}): ${STATE_LABELS[action.state].toLowerCase()}`);
  return {
    count: actions.length,
    tone,
    title: `${actions.length === 1 ? 'Action' : `${actions.length} actions`}\n${lines.join('\n')}`,
  };
}

/** What a run did, in the words of a notice. */
export function outcomeText(outcome: ActionOutcome): string {
  if (outcome === 'approval') return 'needs approval';
  return outcome === 'needs_issue' ? 'runs in the workspace, so run it from its issue' : outcome;
}

/** True when the Run button must first show the folder where the command would run. */
export function asksForFolder(action: Pick<ActionDto, 'run' | 'runIn'>): boolean {
  return action.run !== null && action.runIn === 'workspace';
}

/** The due actions that "Run due actions" fires. A workspace action needs a run that names its issue. */
export function firedTogether(actions: readonly BoardActionDto[]): BoardActionDto[] {
  return actions.filter((action) => action.state === 'due' && action.problems.length === 0 && !asksForFolder(action));
}

/** The notice after "Run due actions": how many actions fired, and how many still wait for their issue. */
export function runDueNotice(runs: readonly ActionRunDto[]): string {
  const waiting = runs.filter((run) => run.outcome === 'needs_issue').length;
  const fired = runs.filter((run) => run.outcome !== 'approval' && run.outcome !== 'needs_issue').length;
  const text = fired ? `Fired ${fired} action${fired === 1 ? '' : 's'}` : 'No action was due';
  if (!waiting) return text;
  const rest = `${waiting} must run from ${waiting === 1 ? 'its' : 'their'} issue`;
  return fired ? `${text}. ${rest}` : `Fired no action. ${rest}`;
}

export function triggerMarkTitle(refs: readonly ActionTriggerRefDto[]): string {
  const lines = refs.map((ref) => `${ref.issue} ${ref.title} (${ref.mode}): ${STATE_LABELS[ref.state].toLowerCase()}`);
  return `A change to this issue can fire:\n${lines.join('\n')}`;
}

/**
 * True when `node` can hold actions: an issue of any type, or a registry
 * template that is not a folder. Periods, resources and squads hold none.
 */
export function holdsActions(node: NodeDto): node is IssueDto | TemplateDto {
  return node.kind === 'issue' || (node.kind === 'template' && node.type !== 'folder');
}

/** Every attribute that an issue type of `config` declares, with its type, for the attribute tests of a trigger. */
export function declaredAttributes(config: ConfigDto): { name: string; type: string }[] {
  const found = new Map<string, string>();
  for (const def of Object.values(config.types)) {
    if (def.kind !== 'issue') continue;
    for (const attribute of def.attributes) found.set(attribute.name, attribute.type);
  }
  return [...found].map(([name, type]) => ({ name, type }));
}
