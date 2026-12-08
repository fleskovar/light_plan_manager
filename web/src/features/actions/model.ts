import type { ActionBadgeDto, ActionState, ActionTriggerRefDto, ConfigDto, IssueDto, NodeDto, TemplateDto } from '$shared';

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
