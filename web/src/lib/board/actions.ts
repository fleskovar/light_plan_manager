import type { NodeDto } from '$shared';

export interface FiredAction {
  issue: string;
  action: string;
  title: string;
  state: 'done' | 'failed';
}

/**
 * The actions that fired between two reads of the board: their state was not
 * `done` or `failed` before, and is now. The workspace reports each one after
 * a poll, because an auto action fires on the server with nobody watching.
 */
export function firedBetween(before: Record<string, NodeDto>, after: Record<string, NodeDto>): FiredAction[] {
  const fired: FiredAction[] = [];
  for (const node of Object.values(after)) {
    if (node.kind !== 'issue') continue;
    const previous = before[node.id];
    if (previous?.kind !== 'issue') continue;
    for (const action of node.actions) {
      if (action.state !== 'done' && action.state !== 'failed') continue;
      const was = previous.actions.find((entry) => entry.id === action.id);
      if (!was || was.state === 'done' || was.state === 'failed') continue;
      fired.push({ issue: node.id, action: action.id, title: action.title, state: action.state });
    }
  }
  return fired;
}
