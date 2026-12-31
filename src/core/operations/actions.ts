import { BUILTIN_DATE_FIELDS } from '../../shared/action-conditions.js';
import type { ActionDef, ActionInputDto } from '../../shared/actions.js';
import { ANY_FLAG, actionToRecord, parseAction } from '../../shared/actions.js';
import { substitute } from '../../shared/template-params.js';
import type { ActionHolder } from '../board/actions.js';
import { commandDigest } from '../board/actions.js';
import type { LoadedBoard } from '../board/load.js';
import { findIssue, findRegistryTemplate } from '../board/query.js';
import { statusIds } from '../config/lookup.js';
import { BoardError } from '../errors.js';
import type { BoardConfig } from '../model/types.js';
import { isFolderTemplate, isValidFlag } from '../model/types.js';
import type { ActionFile } from '../storage/actions.js';
import { appendActionLog, readActionFile, writeActionFile } from '../storage/actions.js';
import { nowIso } from '../storage/document.js';
import { gitIdentity } from '../storage/git.js';
import { readLocal, writeLocal } from '../storage/local.js';
import { boardWrite } from './shared.js';
import { currentUser } from './user.js';

/**
 * Adding, changing, removing, resetting and approving the actions of an
 * issue. `action-runner.ts` fires them.
 *
 * Every write here reads `_actions.md` again inside the board lock and changes
 * one entry, so that a runner that recorded a run a moment earlier keeps its
 * record. The loader never reads the file, so there is no stamp to compare.
 *
 * The approvals are a different kind of write: `.lpm/local.json` belongs to
 * this checkout and is never committed, so approving a command writes no
 * document and takes no lock.
 * @see docs/actions.md
 */

/** The issue or the template with this id. A registry folder holds no actions. */
export function requireHolder(board: LoadedBoard, id: string): ActionHolder {
  const issue = findIssue(board, id);
  if (issue) return issue;
  const template = findRegistryTemplate(board, id);
  if (template && !isFolderTemplate(template)) return template;
  throw new BoardError(
    template ? `${id} is a registry folder, which holds no actions` : `No issue or template with id "${id}"`,
    ['Issues and templates hold actions.'],
  );
}

/** The file of `holder`, or an empty one. A file that does not parse is refused rather than overwritten. */
function requireFile(holder: ActionHolder): ActionFile {
  const file = readActionFile(holder.dir) ?? { raw: [], body: '', error: null };
  if (file.error) {
    throw new BoardError(`The actions of ${holder.id} cannot be read`, [
      file.error,
      `Correct ${holder.id}/_actions.md by hand, then try again.`,
    ]);
  }
  return file;
}

function idOf(raw: unknown): string | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const id = (raw as Record<string, unknown>).id;
  return typeof id === 'string' ? id.trim() : null;
}

function indexOf(file: ActionFile, actionId: string): number {
  return file.raw.findIndex((raw) => idOf(raw) === actionId);
}

function requireIndex(file: ActionFile, holder: ActionHolder, actionId: string): number {
  const index = indexOf(file, actionId);
  if (index < 0) {
    const ids = file.raw.map(idOf).filter((id): id is string => id !== null);
    throw new BoardError(`${holder.id} has no action "${actionId}"`, [
      ids.length ? `Its actions: ${ids.join(', ')}` : 'It has no actions.',
    ]);
  }
  return index;
}

/** Who a run or a reset is recorded as: the resource of this checkout, else the git identity. */
export function actionAuthor(board: LoadedBoard): string {
  const user = currentUser(board);
  if (user?.resource) return `${user.resource.title} (${user.resource.id})`;
  return gitIdentity(board.paths.lpmDir) || 'unknown';
}

/**
 * Turn the input into a definition, and refuse a definition that names a
 * status, a flag or an issue the board does not have. The file format is more
 * forgiving, because a person edits it by hand: `lpm check` reports the same
 * mistakes there as warnings.
 */
/** Every attribute that an issue type declares, with its type. */
function declaredAttributes(config: BoardConfig): Map<string, string> {
  const found = new Map<string, string>();
  for (const type of Object.values(config.issue_types)) {
    for (const [name, def] of Object.entries(type.attributes)) found.set(name, def.type);
  }
  return found;
}

/**
 * What is wrong with the attribute and date tests of a trigger on this board:
 * an attribute that no issue type declares, and a date field that is neither
 * built in nor a date attribute. `buildAction` refuses these, and `lpm check`
 * reports them in a file written by hand.
 */
export function conditionProblems(config: BoardConfig, action: ActionDef): string[] {
  const attributes = declaredAttributes(config);
  const problems: string[] = [];
  for (const name of Object.keys(action.when.attributes)) {
    if (!attributes.has(name)) problems.push(`no issue type declares the attribute "${name}"`);
  }
  for (const field of Object.keys(action.when.dates)) {
    if ((BUILTIN_DATE_FIELDS as readonly string[]).includes(field)) continue;
    if (attributes.get(field) !== 'date') {
      problems.push(
        `"${field}" is not a date field: use ${BUILTIN_DATE_FIELDS.join(', ')} or an attribute of the type date`,
      );
    }
  }
  return problems;
}

export function buildAction(
  board: LoadedBoard,
  input: ActionInputDto,
  fired: ActionDef['fired'] = null,
  holder?: ActionHolder,
): ActionDef {
  const record: Record<string, unknown> = {
    id: input.id,
    title: input.title,
    mode: input.mode,
    when: input.when,
    run_in: input.run_in,
    run: input.run ?? undefined,
    prompt: input.prompt ?? undefined,
    timeout: input.timeout,
  };
  const parsed = parseAction(record);
  if (!parsed.action || parsed.problems.length) {
    throw new BoardError('The action is not valid', parsed.problems);
  }
  const action = { ...parsed.action, fired };

  const statuses = statusIds(board.config);
  const unknown = action.when.status.filter((status) => !statuses.includes(status));
  if (unknown.length) {
    throw new BoardError(`Unknown status "${unknown.join('", "')}"`, [`Available statuses: ${statuses.join(', ')}`]);
  }
  const badFlags = action.when.flag.filter((flag) => flag !== ANY_FLAG && !isValidFlag(flag));
  if (badFlags.length) {
    throw new BoardError(`Unknown flag "${badFlags.join('", "')}"`, [
      `Use blocked, paused, help or ${ANY_FLAG}.`,
    ]);
  }
  const conditions = conditionProblems(board.config, action);
  if (conditions.length) throw new BoardError('The trigger reads a field the board does not have', conditions);
  if (Array.isArray(action.when.source)) {
    // A template may name other templates of its subtree: they become the
    // issues that the same `lpm template apply` creates.
    const resolved = action.when.source.map((id) => {
      const found = findIssue(board, id) ?? (holder?.kind === 'template' ? findRegistryTemplate(board, id) : null);
      if (!found) throw new BoardError(`No issue with id "${id}"`, ['A source must name issues of this board.']);
      return found.id;
    });
    action.when = { ...action.when, source: [...new Set(resolved)] };
  }
  return action;
}

export interface SaveActionOptions {
  /** `create` refuses an id that the issue already has. `update` refuses an id that it does not have. */
  as: 'create' | 'update';
  /**
   * Approve the command for this checkout. The CLI and the web app pass true,
   * because a person typed or read the command. The MCP tools pass false.
   */
  approve?: boolean;
}

export interface SaveActionResult {
  issue: ActionHolder;
  action: ActionDef;
  approved: boolean;
}

/**
 * Add an action to an issue, or replace one. A replaced action keeps its key
 * `fired`: changing a definition does not fire it again. `resetAction` does.
 */
export function saveAction(
  board: LoadedBoard,
  issueId: string,
  input: ActionInputDto,
  options: SaveActionOptions,
): SaveActionResult {
  const holder = requireHolder(board, issueId);
  const result = boardWrite(board, `${options.as === 'create' ? 'add' : 'change'} action ${input.id} of ${holder.id}`, () => {
    const file = requireFile(holder);
    const index = indexOf(file, input.id.trim());
    if (options.as === 'create' && index >= 0) {
      throw new BoardError(`${holder.id} already has an action "${input.id}"`, [
        'Choose another id, or change the existing action.',
      ]);
    }
    if (options.as === 'update') requireIndex(file, holder, input.id.trim());

    const previous = index >= 0 ? parseAction(file.raw[index]).action : null;
    const action = buildAction(board, input, previous?.fired ?? null, holder);
    if (index >= 0) file.raw[index] = actionToRecord(action);
    else file.raw.push(actionToRecord(action));
    writeActionFile(holder.dir, file);
    return action;
  });

  if (options.approve && result.run) approveCommands(board, [result.run]);
  return { issue: holder, action: result, approved: !result.run || isCommandApproved(board, result.run) };
}

/** Remove one action. The run log keeps its entries. */
export function removeAction(board: LoadedBoard, issueId: string, actionId: string): ActionDef | null {
  const holder = requireHolder(board, issueId);
  return boardWrite(board, `remove action ${actionId} of ${holder.id}`, () => {
    const file = requireFile(holder);
    const index = requireIndex(file, holder, actionId);
    const [removed] = file.raw.splice(index, 1);
    writeActionFile(holder.dir, file);
    return parseAction(removed).action;
  });
}

/**
 * Remove the key `fired` from one action, or from every action of the issue,
 * so that the next run can fire it again. Each reset writes an entry in the
 * run log. Returns the ids that were reset.
 */
export function resetAction(board: LoadedBoard, issueId: string, actionId?: string, author?: string): string[] {
  const holder = requireHolder(board, issueId);
  const by = author ?? actionAuthor(board);
  return boardWrite(board, `reset action ${actionId ?? 'all'} of ${holder.id}`, () => {
    const file = requireFile(holder);
    const indexes = actionId ? [requireIndex(file, holder, actionId)] : file.raw.map((_, index) => index);
    const reset: string[] = [];
    const at = nowIso();
    for (const index of indexes) {
      const raw = file.raw[index];
      const id = idOf(raw);
      if (!id || typeof raw !== 'object' || raw === null) continue;
      const entry = { ...(raw as Record<string, unknown>) };
      if (entry.fired === undefined) continue;
      delete entry.fired;
      file.raw[index] = entry;
      file.body = appendActionLog(file.body, { at, action: id, result: 'reset', lines: [`- Reset by ${by}.`] });
      reset.push(id);
    }
    if (reset.length) writeActionFile(holder.dir, file);
    return reset;
  });
}

export function isCommandApproved(board: LoadedBoard, run: string): boolean {
  return readLocal(board.paths).approved_commands.includes(commandDigest(run));
}

/** Add the digests of `commands` to `approved_commands` in `.lpm/local.json`. */
export function approveCommands(board: LoadedBoard, commands: string[]): void {
  const local = readLocal(board.paths);
  const digests = new Set(local.approved_commands);
  for (const command of commands) digests.add(commandDigest(command));
  if (digests.size === local.approved_commands.length) return;
  writeLocal(board.paths, { ...local, approved_commands: [...digests] });
}

/** Remove the digests of `commands` from `.lpm/local.json`. */
export function revokeCommands(board: LoadedBoard, commands: string[]): void {
  const local = readLocal(board.paths);
  const revoked = new Set(commands.map(commandDigest));
  const kept = local.approved_commands.filter((digest) => !revoked.has(digest));
  if (kept.length !== local.approved_commands.length) writeLocal(board.paths, { ...local, approved_commands: kept });
}

export interface ApprovedAction {
  issue: string;
  action: string;
  run: string;
}

/**
 * Approve the commands of one action, of every action of one issue, or of
 * every action on the board. Returns the commands that were approved, so a
 * front end can print each one that a person has now allowed to run.
 */
export function approveActions(board: LoadedBoard, issueId?: string, actionId?: string): ApprovedAction[] {
  const holders = issueId ? [requireHolder(board, issueId)] : board.issues;
  const found: ApprovedAction[] = [];
  for (const holder of holders) {
    const file = readActionFile(holder.dir);
    if (!file) continue;
    if (actionId) requireIndex(file, holder, actionId);
    for (const raw of file.raw) {
      const action = parseAction(raw).action;
      if (!action?.run || (actionId && action.id !== actionId)) continue;
      found.push({ issue: holder.id, action: action.id, run: action.run });
    }
  }
  approveCommands(board, found.map((entry) => entry.run));
  return found;
}

export interface CopyActionsOptions {
  /**
   * Source id -> the id to read instead, for the explicit source ids of each
   * trigger. A copy of a structure points an action that watched a copied
   * issue at the copy. On a copy to an issue, an id of a template that is not
   * in the map is dropped, because the registry is not on the board.
   */
  rename?: Record<string, string>;
  /** Parameter values, filled into the title, the command and the prompt of each action. */
  params?: Record<string, unknown>;
}

/**
 * Copy the actions of one document onto another, with their run state.
 *
 * `lpm copy` and `lpm template apply` call this through `src/sync/patch.ts`
 * for each document they create. The copy keeps the key `fired` of each
 * action, so an action that has fired on the original has fired on the copy.
 * A claim (`running`) is not kept, because no runner finishes it on the copy.
 * The run log is copied too, followed by one entry per action that says where
 * it came from. An entry that `parseAction` refuses is copied unchanged.
 *
 * A copied command keeps its approval only when its text stays the same. A
 * command with parameters filled in is a new text, and waits for a person.
 */
export function copyActions(
  board: LoadedBoard,
  fromId: string,
  toId: string,
  options: CopyActionsOptions = {},
): number {
  const from = requireHolder(board, fromId);
  const to = requireHolder(board, toId);
  const source = readActionFile(from.dir);
  if (!source || (!source.raw.length && !source.body.trim())) return 0;
  if (source.error) {
    throw new BoardError(`The actions of ${from.id} cannot be read, so they were not copied`, [source.error]);
  }
  const rename = options.rename ?? {};
  const fill = (text: string | null): string | null =>
    text === null || !options.params ? text : substitute(text, options.params);
  // On the board, a template id names nothing. In the registry, a copied
  // template can keep watching a template outside the copy.
  const renamed = (id: string): string | null =>
    rename[id] ?? (to.kind === 'issue' && findRegistryTemplate(board, id) ? null : id);

  return boardWrite(board, `copy the actions of ${from.id} to ${to.id}`, () => {
    const target = requireFile(to);
    const at = nowIso();
    const taken = new Set(target.raw.map(idOf).filter((id): id is string => id !== null));
    const notes: string[] = [];
    let copied = 0;
    for (const raw of source.raw) {
      const parsed = parseAction(raw);
      const action = parsed.action;
      if (!action) {
        target.raw.push(raw);
        continue;
      }
      if (taken.has(action.id)) continue;
      taken.add(action.id);
      copied += 1;
      const kept = action.fired && action.fired.result !== 'running' ? `, with its run state (${action.fired.result})` : '';
      notes.push(`- ${action.id}: copied from ${from.id}${kept}.`);
      if (parsed.problems.length) {
        target.raw.push(raw);
        continue;
      }
      const when = Array.isArray(action.when.source)
        ? { ...action.when, source: action.when.source.map(renamed).filter((id): id is string => id !== null) }
        : action.when;
      // A claim is a run in progress on the original. No runner finishes it on the copy.
      const fired = action.fired?.result === 'running' ? null : action.fired;
      target.raw.push(
        actionToRecord({
          ...action,
          title: fill(action.title) ?? action.id,
          run: fill(action.run),
          prompt: fill(action.prompt),
          when,
          fired,
        }),
      );
    }
    const log = [source.body.trim(), target.body.trim()].filter(Boolean).join('\n\n');
    target.body = notes.length
      ? appendActionLog(log, { at, action: 'all', result: 'copied', lines: notes })
      : log;
    writeActionFile(to.dir, target);
    return copied;
  });
}
