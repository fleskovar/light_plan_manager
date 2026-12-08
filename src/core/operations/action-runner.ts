import type { ChildProcess } from 'node:child_process';
import { spawn } from 'node:child_process';
import type { ActionFired, ActionMode, ActionResult, ActionRunDto } from '../../shared/actions.js';
import { firedToRecord } from '../../shared/actions.js';
import type { HeldAction } from '../board/actions.js';
import { boardActions, isDue } from '../board/actions.js';
import type { LoadedBoard } from '../board/load.js';
import { loadBoard } from '../board/load.js';
import { BoardError } from '../errors.js';
import { anyActionFile, appendActionLog, readActionFile, writeActionFile } from '../storage/actions.js';
import { nowIso } from '../storage/document.js';
import type { BoardPaths } from '../storage/paths.js';
import { actionAuthor } from './actions.js';
import { boardWrite } from './shared.js';
import { muteWriteNotes, onBoardWritten } from './write-events.js';

/**
 * Firing the actions that are due.
 *
 * `runActions` fires each due action once, in board order. For an action with
 * a command, it writes a claim first (the key `fired` with the result
 * `running`), releases the lock, runs the command in the project folder, and
 * then records the result and appends a log entry. The claim is a test and set
 * under the board lock, so two runners never start one command twice. An
 * action with only a prompt is claimed and recorded in one write.
 *
 * A command runs only when its digest is in `approved_commands` of
 * `.lpm/local.json`. Without that rule, a command that arrived through
 * `lpm git pull` would run on the next write of anybody on the team.
 *
 * `enableAutoActions` connects the runner to `withBoardWrite`: after each
 * write, it runs the due actions whose mode is `auto`. The CLI turns it on for
 * every command, which includes `lpm mcp` and `lpm ui`.
 * @see docs/actions.md
 */
export interface RunActionsOptions {
  /** Fire only the actions of this mode. Absent: both modes. */
  mode?: ActionMode;
  /** Fire only the actions of this issue. */
  issue?: string;
  /** Fire only this action. Needs `issue`. */
  action?: string;
  /** Fire the selected actions whether or not their trigger holds. Needs `issue`. */
  force?: boolean;
  /** Report what is due and fire nothing. */
  dryRun?: boolean;
  /** The date that `today` in a date test names, `YYYY-MM-DD`. Defaults to the UTC date now. */
  today?: string;
  /** Who the run is recorded as. Defaults to the resource of this checkout, else the git identity. */
  by?: string;
  /** Called before a command starts, so a front end can say what it waits for. */
  onStart?: (held: HeldAction) => void;
}

/** The last part of a command's output that a run keeps. */
export const ACTION_OUTPUT_LIMIT = 8_000;

function select(board: LoadedBoard, options: RunActionsOptions): HeldAction[] {
  if ((options.action || options.force) && !options.issue) {
    throw new BoardError('Name the issue of the action', ['Usage: lpm actions run <issue> [<action>]']);
  }
  const issue = options.issue ? board.byId.get(options.issue) : undefined;
  if (options.issue && !issue) throw new BoardError(`No issue with id "${options.issue}"`);

  const held = boardActions(board, { today: options.today })
    .filter((entry) => !issue || entry.holder.id === issue.id)
    .flatMap((entry) => entry.actions);
  if (options.action && !held.some((entry) => entry.action.id === options.action)) {
    throw new BoardError(`${options.issue} has no action "${options.action}"`);
  }
  return held.filter((entry) => {
    if (options.action && entry.action.id !== options.action) return false;
    if (options.mode && entry.action.mode !== options.mode) return false;
    if (options.force) return entry.action.fired === null && entry.problems.length === 0;
    return isDue(entry);
  });
}

function report(held: HeldAction, outcome: ActionRunDto['outcome'], extra: Partial<ActionRunDto> = {}): ActionRunDto {
  return {
    issue: held.holder.id,
    issueTitle: held.holder.title,
    action: held.action.id,
    title: held.action.title,
    mode: held.action.mode,
    outcome,
    sources: held.matched.map((issue) => issue.id),
    prompt: held.action.prompt,
    exitCode: null,
    output: '',
    error: null,
    ...extra,
  };
}

/**
 * Write `fired` on one action. With `claim`, the write is refused (false) when
 * the action already has a key `fired`, which means another runner got there
 * first. Muted, so the write does not start an auto pass over itself.
 */
function writeFired(
  board: LoadedBoard,
  held: HeldAction,
  fired: ActionFired,
  options: { claim: boolean; log?: Parameters<typeof appendActionLog>[1] },
): boolean {
  const { holder, action } = held;
  return muteWriteNotes(() =>
    boardWrite(board, `action ${action.id} of ${holder.id}: ${fired.result}`, () => {
      const file = readActionFile(holder.dir);
      if (!file || file.error) return false;
      const index = file.raw.findIndex(
        (raw) => typeof raw === 'object' && raw !== null && (raw as Record<string, unknown>).id === action.id,
      );
      if (index < 0) return false;
      const entry = file.raw[index] as Record<string, unknown>;
      if (options.claim && entry.fired !== undefined && entry.fired !== null) return false;
      file.raw[index] = { ...entry, fired: firedToRecord(fired) };
      if (options.log) file.body = appendActionLog(file.body, options.log);
      writeActionFile(holder.dir, file);
      return true;
    }),
  );
}

interface CommandResult {
  exitCode: number | null;
  output: string;
  error: string | null;
}

/**
 * Stop a command and every process it started. The shell is the child, and
 * the command is a grandchild that holds the output pipes, so stopping the
 * shell alone leaves the command running and the pipes open. On Windows,
 * `taskkill /T` stops the tree. Elsewhere the command runs in its own process
 * group, and the signal goes to the group.
 */
function stopTree(child: ChildProcess): void {
  if (child.pid === undefined) return;
  try {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    } else {
      process.kill(-child.pid, 'SIGTERM');
    }
  } catch {
    child.kill();
  }
}

/** How long a stopped command may take to close its pipes before the run gives up on them. */
const STOP_GRACE_MS = 3_000;

/** Run `command` through the shell, keep the last part of its output, and stop it after `timeout` seconds. */
export function runCommand(
  command: string,
  options: { cwd: string; env: NodeJS.ProcessEnv; timeout: number },
): Promise<CommandResult> {
  return new Promise((resolve) => {
    let output = '';
    let timedOut = false;
    let settled = false;
    const keep = (chunk: Buffer): void => {
      output = (output + chunk.toString('utf8')).slice(-ACTION_OUTPUT_LIMIT);
    };
    const finish = (result: CommandResult): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(grace);
      resolve(result);
    };
    const stopped = (): string => `The command did not finish in ${options.timeout} seconds and was stopped.`;

    let child: ChildProcess;
    try {
      child = spawn(command, {
        cwd: options.cwd,
        env: options.env,
        shell: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        // Its own process group outside Windows, so `stopTree` can signal the command too.
        detached: process.platform !== 'win32',
      });
    } catch (error) {
      resolve({ exitCode: null, output: '', error: (error as Error).message });
      return;
    }
    let grace: NodeJS.Timeout | undefined;
    const timer = setTimeout(() => {
      timedOut = true;
      stopTree(child);
      grace = setTimeout(() => finish({ exitCode: null, output, error: stopped() }), STOP_GRACE_MS);
    }, options.timeout * 1000);
    child.stdout?.on('data', keep);
    child.stderr?.on('data', keep);
    child.on('error', (error) => finish({ exitCode: null, output, error: error.message }));
    child.on('close', (code) => finish({ exitCode: timedOut ? null : code, output, error: timedOut ? stopped() : null }));
  });
}

function envFor(board: LoadedBoard, held: HeldAction): NodeJS.ProcessEnv {
  return {
    ...process.env,
    // A nested `lpm` works on this board from any folder.
    LPM_BOARD_PATH: board.paths.lpmDir,
    LPM_ACTION_ID: held.action.id,
    LPM_ACTION_TITLE: held.action.title,
    LPM_ACTION_ISSUE: held.holder.id,
    LPM_ACTION_ISSUE_TITLE: held.holder.title,
    LPM_ACTION_SOURCES: held.matched.map((issue) => issue.id).join(','),
  };
}

function logLines(by: string, held: HeldAction, extra: string[] = []): string[] {
  const sources = held.matched.map((issue) => `${issue.id} (${issue.status}${issue.flag ? `, flag ${issue.flag}` : ''})`);
  return [`Run by ${by}.`, `Trigger: ${sources.length ? sources.join(', ') : 'none, run with --force'}.`, ...extra].map(
    (line) => `- ${line}`,
  );
}

async function fire(board: LoadedBoard, held: HeldAction, by: string, options: RunActionsOptions): Promise<ActionRunDto> {
  const { action } = held;
  const sources = held.matched.map((issue) => issue.id);
  const firedAs = (result: ActionResult, exitCode: number | null = null): ActionFired => ({
    at: nowIso(),
    by,
    result,
    exitCode,
    sources,
  });

  if (!action.run) {
    const fired = firedAs('delivered');
    const done = writeFired(board, held, fired, {
      claim: true,
      log: { at: fired.at, action: action.id, result: 'delivered', lines: logLines(by, held), prompt: action.prompt },
    });
    return report(held, done ? 'delivered' : 'taken');
  }

  if (!writeFired(board, held, firedAs('running'), { claim: true })) return report(held, 'taken');
  options.onStart?.(held);
  const result = await runCommand(action.run, { cwd: board.paths.root, env: envFor(board, held), timeout: action.timeout });
  const ok = result.exitCode === 0 && result.error === null;
  const fired = firedAs(ok ? 'ok' : 'failed', result.exitCode);
  writeFired(board, held, fired, {
    claim: false,
    log: {
      at: fired.at,
      action: action.id,
      result: fired.result,
      lines: logLines(by, held, [
        `Command: \`${action.run.replace(/`/g, "'")}\``,
        `Exit code: ${result.exitCode ?? 'none'}.${result.error ? ` ${result.error}` : ''}`,
      ]),
      prompt: action.prompt,
      output: result.output,
    },
  });
  return report(held, fired.result === 'ok' ? 'ok' : 'failed', {
    exitCode: result.exitCode,
    output: result.output,
    error: result.error,
  });
}

/** Fire the due actions of `board`, one after the other, and report each one. */
export async function runActions(board: LoadedBoard, options: RunActionsOptions = {}): Promise<ActionRunDto[]> {
  const selected = select(board, options);
  const by = options.by ?? actionAuthor(board);
  const runs: ActionRunDto[] = [];
  for (const held of selected) {
    if (held.action.run && !held.approved) runs.push(report(held, 'approval'));
    else if (options.dryRun) runs.push(report(held, 'due'));
    else runs.push(await fire(board, held, by, options));
  }
  return runs;
}

// -- after each write --------------------------------------------------------

/** The environment variable that turns the auto pass off: `0`, `false` or `off`. */
export const AUTO_ACTIONS_ENV_VAR = 'LPM_AUTO_ACTIONS';

export function autoActionsAllowed(): boolean {
  const value = process.env[AUTO_ACTIONS_ENV_VAR]?.trim().toLowerCase();
  return !(value === '0' || value === 'false' || value === 'off');
}

export interface AutoActionsOptions {
  /** Hears the runs of each pass. A pass that fired nothing and found no approval to ask for is not reported. */
  report?: (runs: ActionRunDto[], paths: BoardPaths) => void;
  /** Hears a pass that failed, such as a board that no longer loads. */
  onError?: (error: unknown, paths: BoardPaths) => void;
}

interface Pass {
  paths: BoardPaths;
  running: Promise<void> | null;
  /** A write arrived while the pass ran, so the pass runs once more. */
  again: boolean;
}

const passes = new Map<string, Pass>();
const COLLECTED_LIMIT = 100;
let collected: ActionRunDto[] = [];
let stop: (() => void) | null = null;

async function drain(pass: Pass, options: AutoActionsOptions): Promise<void> {
  // Wait for the rest of the current turn, so that several writes in a row give one pass.
  await new Promise((resolve) => setImmediate(resolve));
  do {
    pass.again = false;
    try {
      if (!anyActionFile(pass.paths.boardDir)) continue;
      const runs = await runActions(loadBoard(pass.paths), { mode: 'auto' });
      if (runs.length) {
        // Only the MCP tools collect these, so a server that never settles keeps a short tail.
        collected = [...collected, ...runs].slice(-COLLECTED_LIMIT);
        options.report?.(runs, pass.paths);
      }
    } catch (error) {
      options.onError?.(error, pass.paths);
    }
  } while (pass.again);
  pass.running = null;
}

/**
 * Run the due auto actions after each write of this process. Returns the
 * function that turns it off again. A second call replaces the first.
 */
export function enableAutoActions(options: AutoActionsOptions = {}): () => void {
  stop?.();
  if (!autoActionsAllowed()) {
    stop = null;
    return () => {};
  }
  const unsubscribe = onBoardWritten((paths) => {
    let pass = passes.get(paths.lpmDir);
    if (!pass) {
      pass = { paths, running: null, again: false };
      passes.set(paths.lpmDir, pass);
    }
    pass.paths = paths;
    if (pass.running) {
      pass.again = true;
      return;
    }
    pass.running = drain(pass, options);
  });
  stop = () => {
    unsubscribe();
    stop = null;
  };
  return stop;
}

/** True when `enableAutoActions` is on in this process. */
export function autoActionsEnabled(): boolean {
  return stop !== null;
}

/**
 * Wait until no auto pass is running, and return the runs of the passes since
 * the last call. The MCP tools call it, so that a tool reply says which
 * actions its write fired.
 */
export async function settleAutoActions(): Promise<ActionRunDto[]> {
  for (;;) {
    const running = [...passes.values()].map((pass) => pass.running).filter((run): run is Promise<void> => run !== null);
    if (!running.length) break;
    await Promise.all(running);
  }
  const runs = collected;
  collected = [];
  return runs;
}
