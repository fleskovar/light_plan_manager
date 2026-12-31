import type { HeldAction, IssueActions, LoadedBoard } from '../core/index.js';
import { autoActionsEnabled, boardActions, readActionLog } from '../core/index.js';
import type {
  ActionBadgeDto,
  ActionDto,
  ActionTriggerRefDto,
  BoardActionsDto,
  IssueActionsDto,
} from '../shared/index.js';
import { describeTrigger } from '../shared/index.js';

/**
 * The actions of a board on the wire. Part of the core-to-wire mapping with
 * `dto.ts`, in a file of its own because only the actions read `_actions.md`.
 */
export function toActionDto(held: HeldAction): ActionDto {
  const { action } = held;
  return {
    id: action.id,
    title: action.title,
    mode: action.mode,
    when: action.when,
    trigger: describeTrigger(action.when),
    runIn: action.runIn,
    run: action.run,
    prompt: action.prompt,
    timeout: action.timeout,
    fired: action.fired,
    state: held.state,
    met: held.met,
    sources: held.sources.map((issue) => issue.id),
    matched: held.matched.map((issue) => issue.id),
    approved: held.approved,
    problems: held.problems,
  };
}

export function toIssueActions(entry: IssueActions): IssueActionsDto {
  return {
    issue: entry.holder.id,
    actions: entry.actions.map(toActionDto),
    log: readActionLog(entry.log),
    problems: entry.problems,
  };
}

/** The actions of one issue. An issue with no `_actions.md` has none. */
export function emptyIssueActions(id: string): IssueActionsDto {
  return { issue: id, actions: [], log: [], problems: [] };
}

export function toBoardActions(board: LoadedBoard, held: IssueActions[] = boardActions(board)): BoardActionsDto {
  return {
    actions: held.flatMap((entry) =>
      entry.actions.map((action) => ({
        ...toActionDto(action),
        issue: entry.holder.id,
        issueTitle: entry.holder.title,
      })),
    ),
    autoEnabled: autoActionsEnabled(),
  };
}

export interface ActionMarks {
  /** Issue id -> the actions it holds. */
  held: Map<string, ActionBadgeDto[]>;
  /** Issue id -> the actions of other issues whose trigger reads it. */
  triggers: Map<string, ActionTriggerRefDto[]>;
}

/** What each issue card shows about actions: the ones it holds and the ones it can fire. */
export function actionMarks(held: IssueActions[]): ActionMarks {
  const marks: ActionMarks = { held: new Map(), triggers: new Map() };
  for (const entry of held) {
    marks.held.set(
      entry.holder.id,
      entry.actions.map((action) => ({
        id: action.action.id,
        title: action.action.title,
        mode: action.action.mode,
        state: action.state,
      })),
    );
    for (const action of entry.actions) {
      for (const source of action.sources) {
        if (source.id === entry.holder.id) continue;
        const list = marks.triggers.get(source.id) ?? [];
        list.push({
          issue: entry.holder.id,
          action: action.action.id,
          title: action.action.title,
          mode: action.action.mode,
          state: action.state,
        });
        marks.triggers.set(source.id, list);
      }
    }
  }
  return marks;
}
