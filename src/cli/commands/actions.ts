import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import type { HeldAction, IssueActions, LoadedBoard } from '../../core/index.js';
import {
  BoardError,
  approveActions,
  boardActions,
  isDue,
  readActionLog,
  readIssueActions,
  removeAction,
  requireHolder,
  resetAction,
  runActions,
  saveAction,
  templateActions,
} from '../../core/index.js';
import type { ActionInputDto, ActionRunDto, ActionState } from '../../shared/index.js';
import { ACTION_RELATIONS, describeTrigger, runActionCommand } from '../../shared/index.js';
import { parseAttrFlags, parseDateFlags } from '../action-flags.js';
import { workspaceOf } from '../conditions.js';
import { requireBoard } from '../context.js';
import { bold, cyan, dim, green, out, pad, plural, red, reportError, yellow } from '../ui.js';

export const help = `Commands and prompts that an issue fires once, when a condition on the board holds.

Usage
  lpm actions [list] [<issue>] [--due] [--json]
  lpm actions show <issue>
  lpm actions add <issue> <action> --status | --flag | --attr | --date ... [options]
  lpm actions edit <issue> <action> [options]
  lpm actions rm <issue> <action>
  lpm actions run [<issue> [<action>]] [--mode manual|auto] [--force] [--dry-run]
                  [--workspace <dir>] [--quiet] [--json]
  lpm actions reset <issue> [<action>]
  lpm actions approve [<issue> [<action>]]

An issue keeps its actions in _actions.md beside its _issue.md. Each action
has a trigger: a set of source issues and a condition on their status, flag,
attributes or dates.
When the trigger holds and the action has not fired, "lpm actions run" fires
it: it runs the command, or prints the prompt, or both.
The run is recorded in the key "fired" of the action and in the run log at the
end of _actions.md. A fired action does not fire again until you reset it.

Modes
  manual   Fires only with "lpm actions run", the MCP tool run_actions or the
           Run button of the web app. The default.
  auto     Also fires after each change that lpm makes to the board through
           the CLI, the MCP server or "lpm ui". Set LPM_AUTO_ACTIONS=0 to turn
           that off for one shell.

Folders (--run-in)
  project    The command runs in the project folder of the board, which is the
             main checkout when a git worktree uses the board. The default.
  workspace  The command runs in the folder where the files of the work change:
             the git worktree that you run lpm in, else the project folder.
             Such an action needs the mode manual, and it fires only when the
             run names its issue: lpm actions run <issue>. A run without an
             issue reports it as "needs issue" and does not fire it.

A command runs only after a person on this checkout approved it. "add" and
"edit" approve the command that you type. "approve" approves the commands
that arrived another way: through git, through an agent, or by hand.

Options of "add" and "edit"
      --title <text>      What the action does, in a few words
      --mode <mode>       manual (default) or auto
      --source <source>   ${ACTION_RELATIONS.join(', ')} (default self),
                          or issue ids separated by commas
      --status <ids>      Status ids, separated by commas
      --flag <reasons>    blocked, paused, help or any, separated by commas
      --attr <test>       A test of an attribute (repeatable):
                            name=a,b   is a or b     name!=a   is not a
                            name>=5    (also >, <, <=)
                            name~text  contains      name?     is set
                            !name?     is empty
      --date <test>       A test of a date (repeatable): field<=today+2
                          (also <, >, >=, =). A date is YYYY-MM-DD, today,
                          today+N or today-N. The fields are created, updated,
                          period.starts, period.ends and the date attributes
      --match <all|any>   all (default): every source issue must meet the
                          condition. any: one is enough
      --run <command>     A shell command
      --run-in <folder>   project (default) or workspace: where the command runs
      --prompt <text>     Instructions for the agent or the person who runs it
      --prompt-file <p>   Read the prompt from a file ("-" for stdin)
      --timeout <s>       Seconds the command may run (default 300)

Options of "run"
      --mode <mode>       Fire only the actions of this mode
      --force             Fire the named actions whether or not their trigger holds
      --dry-run           Print what is due and fire nothing
      --workspace <dir>   The folder for actions with --run-in workspace.
                          Needs an issue
      --quiet             Print nothing when no action fired (for agent hooks).
                          Leaves out the actions that need an issue
      --json              Print the runs as JSON

An empty value clears a list on "edit": --status "", --attr "", --date "".
A date test holds from the day it holds: run "lpm actions run" from a hook or
a scheduler to fire it on that day, because nothing on the board changes then.

A template of the registry holds actions in the same way. They never fire.
"lpm template apply" copies them onto the issues it creates, and "lpm copy"
copies the actions of each document it copies, with their run state.

A command sees LPM_ACTION_ID, LPM_ACTION_TITLE, LPM_ACTION_ISSUE,
LPM_ACTION_ISSUE_TITLE, LPM_ACTION_SOURCES, LPM_ACTION_BRANCH,
LPM_ACTION_BRANCH_BASE and LPM_BOARD_PATH. The two branch variables are empty
for an issue without a work branch (see "lpm branch --help").

Examples
  lpm actions add LP-12 commit --source upstream --status done --mode auto \\
      --run "git commit -am \\"LP-12: start after LP-11\\""
  lpm actions add LP-20 support --source LP-19 --flag help \\
      --prompt "LP-19 asks for support. Read its comments and offer help."
  lpm actions add LP-30 due-soon --attr "priority=high,critical"       --date "needed_by<=today+2" --prompt "LP-30 is due in two days."
  lpm actions add LP-15 report --status in_progress --run-in workspace \\
      --run "./scripts/report.sh"
  lpm actions run LP-15 report
  lpm actions run --quiet
  lpm actions reset LP-12 commit`;

const SUBCOMMANDS = new Set(['list', 'show', 'add', 'edit', 'rm', 'remove', 'run', 'reset', 'approve']);

export function run(args: string[]): number {
  const [first, ...rest] = args;
  switch (first) {
    case 'show':
      return show(rest);
    case 'add':
      return save(rest, 'create');
    case 'edit':
      return save(rest, 'update');
    case 'rm':
    case 'remove':
      return remove(rest);
    case 'run':
      return fire(rest);
    case 'reset':
      return reset(rest);
    case 'approve':
      return approve(rest);
    case 'list':
      return list(rest);
    default:
      return list(args);
  }
}

/** The issue or template that a command names. */
function requireIssueArg(board: LoadedBoard, id: string | undefined, usage: string): string {
  if (!id || SUBCOMMANDS.has(id)) throw new BoardError('Missing issue id', [`Usage: ${usage}`]);
  return requireHolder(board, id).id;
}

const STATE_COLOUR: Record<ActionState, (text: string) => string> = {
  waiting: dim,
  due: cyan,
  approval: yellow,
  running: cyan,
  done: green,
  failed: red,
};

function stateLabel(state: ActionState): string {
  return STATE_COLOUR[state](pad(state === 'approval' ? 'approve' : state, 8));
}

function printAction(held: HeldAction): void {
  const { action } = held;
  out(`  ${bold(pad(action.id, 16))} ${pad(action.mode, 7)} ${stateLabel(held.state)} ${action.title}`);
  out(dim(`    ${describeTrigger(action.when)}`));
  if (action.run) {
    out(dim(`    run: ${action.run}${held.approved ? '' : '  (not approved on this checkout)'}`));
    out(dim(`    run in: ${action.runIn}`));
  }
  if (action.prompt) out(dim(`    prompt: ${action.prompt.split('\n')[0]}`));
  if (action.fired) {
    const code = action.fired.exitCode === null ? '' : `, exit ${action.fired.exitCode}`;
    out(dim(`    fired ${action.fired.at} by ${action.fired.by || 'unknown'}: ${action.fired.result}${code}`));
  }
  for (const problem of held.problems) out(yellow(`    warning: ${problem}`));
}

function printIssue(entry: IssueActions, filter: (held: HeldAction) => boolean): void {
  const actions = entry.actions.filter(filter);
  if (!actions.length && !entry.problems.length) return;
  out(`${bold(entry.holder.id)}  ${entry.holder.title}`);
  for (const held of actions) printAction(held);
  for (const problem of entry.problems) out(yellow(`  warning: ${problem}`));
  out();
}

function list(args: string[]): number {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { due: { type: 'boolean' }, json: { type: 'boolean' } },
  });
  const board = requireBoard();
  const only = positionals[0] ? requireIssueArg(board, positionals[0], 'lpm actions list <issue>') : null;
  // Template actions never fire, so a list of what is due leaves them out.
  const all = values.due ? boardActions(board) : [...boardActions(board), ...templateActions(board)];
  const entries = all.filter((entry) => !only || entry.holder.id === only);
  const filter = (held: HeldAction): boolean => !values.due || isDue(held);

  if (values.json) {
    const rows = entries.flatMap((entry) =>
      entry.actions.filter(filter).map((held) => ({
        issue: entry.holder.id,
        ...held.action,
        state: held.state,
        met: held.met,
        approved: held.approved,
        problems: held.problems,
      })),
    );
    out(JSON.stringify(rows, null, 2));
    return 0;
  }

  const count = entries.reduce((sum, entry) => sum + entry.actions.filter(filter).length, 0);
  if (!count) {
    out(dim(values.due ? 'No action is due.' : only ? `${only} has no actions.` : 'No issue holds an action.'));
    return 0;
  }
  for (const entry of entries) printIssue(entry, filter);
  out(dim(plural(count, values.due ? 'due action' : 'action')));
  return 0;
}

function show(args: string[]): number {
  const { positionals } = parseArgs({ args, allowPositionals: true, options: {} });
  const board = requireBoard();
  const id = requireIssueArg(board, positionals[0], 'lpm actions show <issue>');
  const entry = readIssueActions(board, requireHolder(board, id));
  if (!entry) {
    out(dim(`${id} has no actions. Add one with "lpm actions add ${id} <action> ...".`));
    return 0;
  }
  printIssue(entry, () => true);
  const log = readActionLog(entry.log);
  out(bold('Run log'));
  if (!log.length) out(dim('  nothing has run yet'));
  for (const item of log) {
    out(`  ${cyan(item.at)}  ${item.action}  ${item.result}`);
    for (const line of item.text.split('\n')) out(dim(`    ${line}`));
  }
  return 0;
}

function splitList(value: string | undefined): string[] | undefined {
  if (value === undefined) return undefined;
  return value
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
}

function readPrompt(value: string | undefined, file: string | undefined): string | undefined {
  if (file === undefined) return value;
  try {
    return readFileSync(file === '-' ? 0 : file, 'utf8');
  } catch (error) {
    throw new BoardError(`Could not read ${file}`, [(error as Error).message]);
  }
}

function save(args: string[], as: 'create' | 'update'): number {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      title: { type: 'string' },
      mode: { type: 'string' },
      source: { type: 'string' },
      status: { type: 'string' },
      flag: { type: 'string' },
      match: { type: 'string' },
      run: { type: 'string' },
      'run-in': { type: 'string' },
      prompt: { type: 'string' },
      'prompt-file': { type: 'string' },
      timeout: { type: 'string' },
      attr: { type: 'string', multiple: true },
      date: { type: 'string', multiple: true },
    },
  });
  const usage = `lpm actions ${as === 'create' ? 'add' : 'edit'} <issue> <action> [options]`;
  const board = requireBoard();
  const issueId = requireIssueArg(board, positionals[0], usage);
  const actionId = positionals[1];
  if (!actionId) throw new BoardError('Missing action id', [`Usage: ${usage}`]);

  const current =
    as === 'update'
      ? readIssueActions(board, requireHolder(board, issueId))?.actions.find((held) => held.action.id === actionId)?.action
      : undefined;
  if (as === 'update' && !current) throw new BoardError(`${issueId} has no action "${actionId}"`);

  const relation = (ACTION_RELATIONS as readonly string[]).includes(values.source ?? '');
  const source = values.source === undefined ? undefined : relation ? values.source : splitList(values.source);
  const timeout = values.timeout === undefined ? undefined : Number(values.timeout);
  const prompt = readPrompt(values.prompt, values['prompt-file']);
  // An empty value removes the command or the prompt.
  const run = values.run === undefined ? current?.run : values.run || null;
  // Only a command has a folder, so the folder goes when the command goes.
  const runIn = values['run-in'] ?? (run && current?.run ? current.runIn : undefined);
  const input: ActionInputDto = {
    id: actionId,
    title: values.title ?? current?.title,
    mode: (values.mode ?? current?.mode) as ActionInputDto['mode'],
    when: {
      source: (source ?? current?.when.source) as ActionInputDto['when']['source'],
      status: splitList(values.status) ?? current?.when.status,
      flag: splitList(values.flag) ?? current?.when.flag,
      attributes: parseAttrFlags(values.attr) ?? current?.when.attributes,
      dates: parseDateFlags(values.date) ?? current?.when.dates,
      match: (values.match ?? current?.when.match) as ActionInputDto['when']['match'],
    },
    run_in: runIn as ActionInputDto['run_in'],
    run,
    prompt: prompt === undefined ? current?.prompt : prompt || null,
    timeout: timeout ?? current?.timeout,
  };

  const result = saveAction(board, issueId, input, { as, approve: true });
  out(`${green(as === 'create' ? 'Added' : 'Changed')} action ${bold(result.action.id)} of ${bold(issueId)}`);
  out(dim(`  ${result.action.mode}, ${describeTrigger(result.action.when)}`));
  if (result.action.runIn === 'workspace') {
    out(dim(`  It runs in the workspace. Fire it there with "${runActionCommand(issueId, actionId)}".`));
  }
  if (result.action.fired) out(dim(`  It has fired. Run "lpm actions reset ${issueId} ${actionId}" to let it fire again.`));
  return 0;
}

function remove(args: string[]): number {
  const { positionals } = parseArgs({ args, allowPositionals: true, options: {} });
  const board = requireBoard();
  const issueId = requireIssueArg(board, positionals[0], 'lpm actions rm <issue> <action>');
  if (!positionals[1]) throw new BoardError('Missing action id', ['Usage: lpm actions rm <issue> <action>']);
  removeAction(board, issueId, positionals[1]);
  out(`${green('Removed')} action ${bold(positionals[1])} of ${bold(issueId)}`);
  return 0;
}

function reset(args: string[]): number {
  const { positionals } = parseArgs({ args, allowPositionals: true, options: {} });
  const board = requireBoard();
  const issueId = requireIssueArg(board, positionals[0], 'lpm actions reset <issue> [<action>]');
  const ids = resetAction(board, issueId, positionals[1]);
  if (!ids.length) out(dim(`Nothing to reset: no action of ${issueId} has fired.`));
  else out(`${green('Reset')} ${ids.map((id) => bold(id)).join(', ')} of ${bold(issueId)}. The next run can fire ${ids.length === 1 ? 'it' : 'them'} again.`);
  return 0;
}

function approve(args: string[]): number {
  const { positionals } = parseArgs({ args, allowPositionals: true, options: {} });
  const board = requireBoard();
  const issueId = positionals[0] ? requireIssueArg(board, positionals[0], 'lpm actions approve [<issue> [<action>]]') : undefined;
  const approved = approveActions(board, issueId, positionals[1]);
  if (!approved.length) {
    out(dim('No command to approve.'));
    return 0;
  }
  out(green(`Approved ${plural(approved.length, 'command')} for this checkout:`));
  for (const entry of approved) out(`  ${bold(entry.issue)} ${entry.action}: ${entry.run}`);
  return 0;
}

/** The outcomes that a person reads in other words. */
const OUTCOME_LABELS: Partial<Record<ActionRunDto['outcome'], string>> = {
  approval: 'needs approval',
  needs_issue: 'needs issue',
};

function printRun(run: ActionRunDto): void {
  const waits = run.outcome === 'approval' || run.outcome === 'needs_issue';
  const colour = run.outcome === 'failed' ? red : waits ? yellow : run.outcome === 'due' ? cyan : green;
  out(`${bold(run.issue)} ${run.action}  ${run.title}  ${dim(`(${run.mode})`)}`);
  const parts: string[] = [colour(OUTCOME_LABELS[run.outcome] ?? run.outcome)];
  if (run.exitCode !== null) parts.push(`exit ${run.exitCode}`);
  if (run.sources.length) parts.push(`trigger ${run.sources.join(', ')}`);
  out(`  ${parts.join(dim(' · '))}`);
  if (run.folder) out(dim(`  folder ${run.folder}`));
  if (run.error) out(red(`  ${run.error}`));
  if (run.outcome === 'approval') out(dim(`  Read the command, then run "lpm actions approve ${run.issue} ${run.action}".`));
  if (run.outcome === 'needs_issue') {
    out(dim(`  It runs in the workspace. In the folder of that work, run "${runActionCommand(run.issue, run.action)}".`));
  }
  const output = run.output.trimEnd().split('\n').slice(-12).filter(Boolean);
  for (const line of output) out(dim(`  | ${line}`));
  // Prompts go out whole and undimmed: an agent hook reads them as instructions.
  if (run.prompt && run.outcome !== 'approval' && run.outcome !== 'taken') {
    out('  Prompt:');
    for (const line of run.prompt.split('\n')) out(`    ${line}`);
  }
  out();
}

function fire(args: string[]): number {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      mode: { type: 'string' },
      force: { type: 'boolean' },
      'dry-run': { type: 'boolean' },
      workspace: { type: 'string' },
      quiet: { type: 'boolean' },
      json: { type: 'boolean' },
    },
  });
  if (values.mode !== undefined && values.mode !== 'manual' && values.mode !== 'auto') {
    throw new BoardError(`Invalid --mode "${values.mode}"`, ['Use manual or auto.']);
  }
  const board = requireBoard();
  const issue = positionals[0] ? requireIssueArg(board, positionals[0], 'lpm actions run [<issue> [<action>]]') : undefined;

  void runActions(board, {
    issue,
    action: positionals[1],
    mode: values.mode as 'manual' | 'auto' | undefined,
    force: values.force,
    dryRun: values['dry-run'],
    workspace: values.workspace === undefined ? undefined : workspaceOf(board, values.workspace),
    onStart: (held) => {
      if (!values.json && !values.quiet) out(dim(`Running ${held.holder.id} ${held.action.id}: ${held.action.run}`));
    },
  })
    .then((all) => {
      // A hook runs this for one agent, and the action belongs to the agent of its issue.
      const runs = values.quiet ? all.filter((entry) => entry.outcome !== 'needs_issue') : all;
      if (runs.some((entry) => entry.outcome === 'failed')) process.exitCode = 1;
      if (values.json) {
        out(JSON.stringify(runs, null, 2));
        return;
      }
      if (!runs.length) {
        if (!values.quiet) out(dim('No action is due.'));
        return;
      }
      for (const entry of runs) printRun(entry);
    })
    .catch((error: unknown) => {
      reportError(error);
      process.exitCode = 1;
    });
  return 0;
}

/** One line per run of an auto pass, on stderr, so that stdout stays the command's own. */
export function describeAutoRun(run: ActionRunDto): string {
  if (run.outcome === 'approval') {
    return `auto action ${run.issue} ${run.action} waits for approval: run "lpm actions approve ${run.issue} ${run.action}"`;
  }
  const code = run.exitCode === null ? '' : `, exit ${run.exitCode}`;
  return `auto action ${run.issue} ${run.action} (${run.title}): ${run.outcome}${code}${run.error ? `. ${run.error}` : ''}`;
}
