import { parseArgs } from 'node:util';
import type { Issue, IssueConditions, LoadedBoard } from '../../core/index.js';
import {
  BoardError,
  approveConditions,
  beginConditions,
  checkConditions,
  findIssue,
  isUnverified,
  readConditionFile,
  readIssueConditions,
  removeCondition,
  saveCondition,
} from '../../core/index.js';
import type { ConditionInputDto, ConditionKind } from '../../shared/index.js';
import { CONDITION_KINDS, describeCondition } from '../../shared/index.js';
import { announceCheck, approvalHint, finishLater, printReport, workspaceOf } from '../conditions.js';
import { requireBoard } from '../context.js';
import { bold, cyan, dim, green, out, plural, yellow } from '../ui.js';

export const help = `Conditions that must pass before an issue closes.

Usage
  lpm conditions [list] [<issue>] [--json]
  lpm conditions add <issue> <condition> [options]
  lpm conditions edit <issue> <condition> [options]
  lpm conditions rm <issue> <condition>
  lpm conditions approve [<issue> [<condition>]]
  lpm conditions begin <issue> [--replace] [--workspace <dir>] [--json]
  lpm conditions check <issue> [--workspace <dir>] [--json]

An issue keeps its conditions in _conditions.md beside its _issue.md. "lpm task
done" runs them and closes the issue only when all of them pass. An issue that
closes in another way counts as open until its conditions pass. "lpm check"
reports such an issue, and "lpm check --fix" runs its conditions.

Kinds
  files     Files must change, or must not change, from the start of the work.
            It reads git, so it also counts a change that is not committed.
  command   A command must end with exit code 0.
  measure   A command prints one number, and the number must be in the limits.

The start of the work is the baseline: the git commit and the numbers that
"lpm task start" records with the first claim. "begin" records it by hand.

Options of "add" and "edit"
      --title <text>       What the condition is for, in a few words
      --use <name>         A definition under "conditions" in .lpm/config.yml
      --kind <kind>        ${CONDITION_KINDS.join(', ')}. The other options
                           give the kind, so you can leave it out
      --changed <glob>     files: a path pattern that must change (repeatable)
      --unchanged <glob>   files: a path pattern that must not change (repeatable)
      --run <command>      command, measure: a shell command, run in the workspace
      --timeout <s>        Seconds the command may run (default 300)
      --increases-by <n>   measure: how much the number must increase. 0 means
                           that it must not decrease
      --at-least <n>       measure: the smallest number that passes.
                           files: how many files must change (default 1)
      --at-most <n>        measure: the largest number that passes

On "edit", an empty value removes the option: --title "".

Other options
      --replace            begin: replace the baseline. The changes that were
                           made until now then count for nothing
      --workspace <dir>    The folder where the files change and the commands
                           run. The default is the git worktree that you are in,
                           or the project folder of the board
      --json               Print JSON

A command runs only after a person on this checkout approved it. "add" and
"edit" approve the command that you type. "approve" approves the commands that
arrived another way: through git, through an agent, or by hand.

A command sees LPM_CONDITION_ID and LPM_CONDITION_ISSUE. "check" exits with 1
when a condition does not pass. It never closes the issue.

Examples
  lpm conditions add LP-12 guide --changed docs/guide.md
  lpm conditions add LP-12 generated --unchanged "src/generated/**"
  lpm conditions add LP-12 tests --run "npm test"
  lpm conditions add LP-12 new-tests --use test-count --increases-by 3
  lpm conditions check LP-12`;

const SUBCOMMANDS = new Set(['list', 'add', 'edit', 'rm', 'remove', 'approve', 'begin', 'check']);

export function run(args: string[]): number {
  const [first, ...rest] = args;
  switch (first) {
    case 'add':
      return save(rest, 'create');
    case 'edit':
      return save(rest, 'update');
    case 'rm':
    case 'remove':
      return remove(rest);
    case 'approve':
      return approve(rest);
    case 'begin':
      return begin(rest);
    case 'check':
      return check(rest);
    case 'list':
      return list(rest);
    default:
      return list(args);
  }
}

function requireIssueArg(board: LoadedBoard, id: string | undefined, usage: string): Issue {
  if (!id || SUBCOMMANDS.has(id)) throw new BoardError('Missing issue id', [`Usage: ${usage}`]);
  const issue = findIssue(board, id);
  if (!issue) throw new BoardError(`No issue with id "${id}"`, ['Only an issue can have conditions.']);
  return issue;
}

function stateOf(board: LoadedBoard, held: IssueConditions): string {
  if (held.hasRecord) return green('passed');
  if (isUnverified(board, held.issue)) return yellow(`"${held.issue.status}" but unverified, so it counts as open`);
  return held.baseline ? dim(`started ${held.baseline.at} by ${held.baseline.by || 'unknown'}`) : dim('not started');
}

function list(args: string[]): number {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { json: { type: 'boolean' } },
  });
  const board = requireBoard();
  const only = positionals[0] ? requireIssueArg(board, positionals[0], 'lpm conditions list <issue>') : null;
  const all = (only ? [only] : board.issues)
    .map((issue) => readIssueConditions(board, issue))
    .filter((held): held is IssueConditions => held !== null);

  if (values.json) {
    const rows = all.map(({ issue, conditions, baseline, hasRecord, problems }) => ({
      issue: issue.id,
      status: issue.status,
      unverified: isUnverified(board, issue),
      passed: hasRecord,
      baseline,
      conditions,
      problems,
    }));
    out(JSON.stringify(rows, null, 2));
    return 0;
  }
  if (!all.length) {
    out(dim(only ? `${only.id} has no conditions.` : 'No issue has conditions.'));
    return 0;
  }
  for (const held of all) {
    out(`${bold(held.issue.id)}  ${held.issue.title}  ${stateOf(board, held)}`);
    for (const condition of held.conditions) {
      const title = condition.title === condition.id ? '' : `  ${condition.title}`;
      out(`  ${bold(condition.id)}${title}`);
      out(dim(`    ${condition.requires}`));
      if (!condition.approved) out(yellow('    nobody approved this command on this checkout'));
      for (const problem of condition.problems) out(yellow(`    warning: ${problem}`));
    }
    for (const problem of held.problems) out(yellow(`  warning: ${problem}`));
    out();
  }
  out(dim(plural(all.reduce((sum, held) => sum + held.conditions.length, 0), 'condition')));
  return 0;
}

function numberFlag(name: string, value: string | undefined): number | undefined {
  if (value === undefined || !value.trim()) return undefined;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) throw new BoardError(`Invalid --${name} "${value}"`, ['Expected a number.']);
  return parsed;
}

/** The kind that the options describe. */
function kindOf(input: ConditionInputDto): ConditionKind {
  if (input.changed || input.unchanged) return 'files';
  const limited = [input.increases_by, input.at_least, input.at_most].some((value) => value !== undefined);
  return limited ? 'measure' : 'command';
}

function save(args: string[], as: 'create' | 'update'): number {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      title: { type: 'string' },
      use: { type: 'string' },
      kind: { type: 'string' },
      changed: { type: 'string', multiple: true },
      unchanged: { type: 'string', multiple: true },
      run: { type: 'string' },
      timeout: { type: 'string' },
      'increases-by': { type: 'string' },
      'at-least': { type: 'string' },
      'at-most': { type: 'string' },
    },
  });
  const usage = `lpm conditions ${as === 'create' ? 'add' : 'edit'} <issue> <condition> [options]`;
  const board = requireBoard();
  const issue = requireIssueArg(board, positionals[0], usage);
  const id = positionals[1];
  if (!id) throw new BoardError('Missing condition id', [`Usage: ${usage}`]);

  const current = as === 'update' ? currentEntry(issue, id) : null;
  if (as === 'update' && !current) throw new BoardError(`${issue.id} has no condition "${id}"`);

  const input: ConditionInputDto = { ...current, id };
  // An absent option keeps the current value, and an empty one removes it.
  const set = <K extends keyof ConditionInputDto>(key: K, given: unknown, value: ConditionInputDto[K] | undefined): void => {
    if (given === undefined) return;
    if (value === undefined || value === '' || (Array.isArray(value) && !value.length)) delete input[key];
    else input[key] = value;
  };
  const patterns = (list: string[] | undefined): string[] | undefined =>
    list?.map((entry) => entry.trim()).filter(Boolean);
  set('title', values.title, values.title);
  set('use', values.use, values.use);
  set('changed', values.changed, patterns(values.changed));
  set('unchanged', values.unchanged, patterns(values.unchanged));
  set('run', values.run, values.run);
  set('timeout', values.timeout, numberFlag('timeout', values.timeout));
  set('increases_by', values['increases-by'], numberFlag('increases-by', values['increases-by']));
  set('at_least', values['at-least'], numberFlag('at-least', values['at-least']));
  set('at_most', values['at-most'], numberFlag('at-most', values['at-most']));
  if (input.use) {
    delete input.kind;
    if (values.kind) input.kind = values.kind as ConditionKind;
  } else {
    input.kind = (values.kind as ConditionKind | undefined) ?? kindOf(input);
  }

  const result = saveCondition(board, issue.id, input, { as, approve: true });
  out(`${green(as === 'create' ? 'Added' : 'Changed')} condition ${bold(result.condition.id)} of ${bold(issue.id)}`);
  out(dim(`  ${describeCondition(result.condition)}`));
  if (result.missingStart) {
    out(yellow('  The work has started, and the baseline has no number for this condition.'));
    out(`  ${dim('Take a new baseline with')} ${cyan(`lpm conditions begin ${issue.id} --replace`)}`);
  }
  return 0;
}

/** The entry as `_conditions.md` holds it. Its keys are the ones of `ConditionInputDto`. */
function currentEntry(issue: Issue, id: string): ConditionInputDto | null {
  const found = readConditionFile(issue.dir)?.raw.find((raw) => {
    const entry = raw as Record<string, unknown> | null;
    return entry !== null && typeof entry === 'object' && (entry.id ?? entry.use) === id;
  });
  return (found as ConditionInputDto | undefined) ?? null;
}

function remove(args: string[]): number {
  const { positionals } = parseArgs({ args, allowPositionals: true, options: {} });
  const usage = 'lpm conditions rm <issue> <condition>';
  const board = requireBoard();
  const issue = requireIssueArg(board, positionals[0], usage);
  if (!positionals[1]) throw new BoardError('Missing condition id', [`Usage: ${usage}`]);
  removeCondition(board, issue.id, positionals[1]);
  out(`${green('Removed')} condition ${bold(positionals[1])} of ${bold(issue.id)}`);
  return 0;
}

function approve(args: string[]): number {
  const { positionals } = parseArgs({ args, allowPositionals: true, options: {} });
  const board = requireBoard();
  const issue = positionals[0]
    ? requireIssueArg(board, positionals[0], 'lpm conditions approve [<issue> [<condition>]]')
    : null;
  const approved = approveConditions(board, issue?.id, positionals[1]);
  if (!approved.length) {
    out(dim('No command to approve.'));
    return 0;
  }
  out(green(`Approved ${plural(approved.length, 'command')} for this checkout:`));
  for (const entry of approved) out(`  ${bold(entry.issue)} ${entry.condition}: ${entry.run}`);
  return 0;
}

const RUN_OPTIONS = {
  workspace: { type: 'string' },
  json: { type: 'boolean' },
} as const;

function begin(args: string[]): number {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { ...RUN_OPTIONS, replace: { type: 'boolean' } },
  });
  const board = requireBoard();
  const issue = requireIssueArg(board, positionals[0], 'lpm conditions begin <issue> [--replace]');
  const workspace = workspaceOf(board, values.workspace);
  return finishLater(
    beginConditions(board, issue, { workspace, replace: values.replace, onStart: announceCheck }).then((baseline) => {
      if (values.json) {
        out(JSON.stringify(baseline, null, 2));
        return;
      }
      out(`${green('Wrote')} the baseline of ${bold(issue.id)}`);
      out(`  commit    ${baseline.commit ?? dim('none, because the workspace is not a git repository')}`);
      const dirty = Object.keys(baseline.dirty).length;
      if (dirty) out(`  changes   ${dim(`${plural(dirty, 'file')} already differ from the commit and do not count`)}`);
      for (const [id, value] of Object.entries(baseline.numbers)) out(`  ${id}: ${value}`);
    }),
  );
}

function check(args: string[]): number {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: RUN_OPTIONS });
  const board = requireBoard();
  const issue = requireIssueArg(board, positionals[0], 'lpm conditions check <issue>');
  const workspace = workspaceOf(board, values.workspace);
  if (!board.conditions.has(issue.id) && !values.json) {
    out(dim(`${issue.id} has no conditions.`));
    return 0;
  }
  return finishLater(
    checkConditions(board, issue, { workspace, onStart: announceCheck }).then((report) => {
      if (!report.complete) process.exitCode = 1;
      if (values.json) {
        out(JSON.stringify(report, null, 2));
        return;
      }
      printReport(report);
      const hint = approvalHint(report);
      if (hint) out(`\n${hint}`);
    }),
  );
}
