import { parseArgs } from 'node:util';
import type { BoardUpdatePlan } from '../../core/index.js';
import {
  BUILTIN_TEMPLATES,
  BoardError,
  applyBoardUpdate,
  planBoardUpdate,
  releaseNotesUrl,
} from '../../core/index.js';
import { draftRemoteStatus } from '../../remote/board-update.js';
import { requireBoard } from '../context.js';
import { confirm } from '../prompt.js';
import { bold, cyan, dim, green, out, red, yellow } from '../ui.js';

/**
 * Commands about the board as a whole. `lpm board update` is a thin printer
 * over `planBoardUpdate` and `applyBoardUpdate` in
 * `core/operations/board-update.ts`, with the remote drafter of
 * `remote/board-update.ts`. The command decides nothing about what changes.
 */

export const help = `Bring a board up to the built-in template of the installed light-plan.

Usage
  lpm board update                     Show the changes, ask, then write them
  lpm board update --check             Show the changes and write nothing
  lpm board update --yes               Write the changes without the question
  lpm board update --template <name>   Compare the board with this built-in template

Options
      --check              Show the plan only. The command writes nothing.
  -y, --yes                Write without asking. Required when no terminal can answer.
      --template <name>    scrum, kanban or blank. Use it when the board records no
                           template and its issue types match none.

A board copies its config and its starter layouts from a built-in template
once, at \`lpm init\`. \`lpm board update\` brings the later changes of the
template to the board:

  .lpm/config.yml          Each change of the template since the board's version,
                           for example a new issue type or the review gate. A change
                           is applied whole or skipped, with the reason.
  remotes                  A new status gets a drafted mapping in each remote, the
                           value that \`lpm remote add\` drafts for it.
  .lpm/templates/          A missing starter layout is added. A copy that nobody
                           edited is replaced with the new starter. A copy that a
                           person edited is kept.
  board_template           The key records the template and the light-plan version.

The command prints the plan and a link to the release notes, then asks before
it writes. It never moves an issue. When the update gates a parent whose
children are finished, run \`lpm check --fix\` to move the parent to review.

The template comes from the key \`board_template\` in .lpm/config.yml, which
\`lpm init\` writes. A board created before that key existed is matched by its
issue types. See docs/board-updates.md.

Examples
  lpm board update --check
  lpm board update
  lpm board update --template scrum --yes`;

const ACTIONS: Record<string, string> = {
  add: 'new starter',
  replace: 'newer starter. Your copy is an older starter that nobody edited',
};

function templateLine(plan: BoardUpdatePlan): string {
  if (!plan.template) return yellow(plan.templateNote ?? 'unknown');
  const how =
    plan.source === 'recorded'
      ? 'recorded in board_template'
      : plan.source === 'detected'
        ? 'detected from the issue types'
        : 'named by --template';
  return `${bold(plan.template)} ${dim(`(${how})`)}`;
}

function printPlan(plan: BoardUpdatePlan): void {
  out(`${bold('Board update')}  light-plan ${bold(plan.installed)}`);
  out(`  ${dim('template')}   ${templateLine(plan)}`);
  out(
    `  ${dim('board')}      ${
      plan.recorded ? `last updated with light-plan ${plan.recorded.version}` : 'records no light-plan version'
    }`,
  );
  out(`  ${dim('changes')}    ${cyan(releaseNotesUrl())}`);

  if (plan.config.length || plan.skipped.length) {
    out('');
    out(`${bold('Config')}  ${dim('.lpm/config.yml')}`);
    for (const change of plan.config) {
      out(`  ${green('+')} ${change.id} ${dim(`(${change.since})`)}  ${change.summary}`);
      for (const step of change.steps) out(dim(`      ${step}`));
    }
    for (const change of plan.skipped) {
      out(`  ${yellow('-')} ${change.id} ${dim(`(${change.since})`)}  ${yellow('skipped')}  ${change.summary}`);
      out(dim(`      ${change.reason}`));
    }
  }

  if (plan.remotes.length || plan.gaps.length) {
    out('');
    out(bold('Remotes'));
    for (const draft of plan.remotes) {
      out(`  ${green('+')} ${draft.remote}: ${draft.status} ${dim('->')} ${JSON.stringify(draft.value)}`);
    }
    for (const gap of plan.gaps) {
      const [remote, status] = gap.split(': ');
      out(`  ${yellow('!')} ${gap} ${dim(`has no draft. Map it under remotes.${remote}.mapping.statuses.${status}.`)}`);
    }
  }

  if (plan.starters.length || plan.kept.length) {
    out('');
    out(`${bold('Starter layouts')}  ${dim('.lpm/templates/')}`);
    for (const starter of plan.starters) {
      const mark = starter.action === 'add' ? green('+') : cyan('~');
      out(`  ${mark} ${starter.file}  ${dim(ACTIONS[starter.action]!)}`);
    }
    for (const file of plan.kept) {
      out(`  ${dim('=')} ${file}  ${dim('kept. A person edited it. Compare it with the starter in the package.')}`);
    }
  }

  if (plan.record) {
    out('');
    out(`${bold('Record')}  ${dim('board_template in .lpm/config.yml')}`);
    const from = plan.recorded ? `${plan.recorded.name} ${plan.recorded.version}` : 'none';
    out(`  ${cyan('~')} ${from} ${dim('->')} ${plan.template} ${plan.installed}`);
  }

  if (plan.rollups.length) {
    out('');
    out(`${bold('After the update')}  ${dim('`lpm check --fix` moves these parents. The update does not.')}`);
    for (const rollup of plan.rollups) {
      const nobody = rollup.assignee ? '' : `  ${yellow('no assignee: the queue offers its review to nobody')}`;
      out(`  ${rollup.id} ${rollup.title}  ${dim(`${rollup.from} ->`)} ${rollup.to}${nobody}`);
    }
  }
}

function runUpdate(args: string[]): number {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      check: { type: 'boolean' },
      yes: { type: 'boolean', short: 'y' },
      template: { type: 'string' },
    },
  });
  if (positionals.length) {
    throw new BoardError(`Unexpected argument "${positionals[0]}"`, ['Usage: lpm board update [--check] [--yes] [--template <name>]']);
  }
  const board = requireBoard();
  const options = {
    ...(values.template !== undefined ? { template: values.template } : {}),
    draftStatus: draftRemoteStatus,
  };
  const plan = planBoardUpdate(board.paths, options);
  printPlan(plan);
  out('');

  if (!plan.changes && !plan.record) {
    if (!plan.template) {
      out(dim(`Pass --template with one of ${BUILTIN_TEMPLATES.join(', ')} to compare the board with a built-in template.`));
      return 0;
    }
    out(`${green('Up to date')}  The board has every change of the ${plan.template} template of light-plan ${plan.installed}.`);
    return 0;
  }

  if (values.check === true) {
    out(dim(`Run ${cyan('lpm board update')} to write these changes.`));
    return 0;
  }
  if (values.yes !== true) {
    // A run without a terminal has nobody to answer, so it stops instead of
    // answering for the person. The same rule as `lpm remote push`.
    const interactive = process.stdin.isTTY === true && process.stdout.isTTY === true;
    if (!interactive) {
      throw new BoardError('Nothing was written: the update needs a confirmation', [
        'Run the command in a terminal, or pass --yes to write the changes without the question.',
      ]);
    }
    out(dim(`Read the release notes first: ${releaseNotesUrl()}`));
    if (!confirm(plan.changes ? 'Update the board?' : 'Write the new version into board_template?', false)) {
      out(dim('Nothing was written.'));
      return 0;
    }
  }

  const result = applyBoardUpdate(board.paths, plan, options);
  out(
    plan.changes
      ? `${green('Updated')}  the board to the ${plan.template ? `${plan.template} template` : 'starter layouts'} of light-plan ${plan.installed}`
      : `${green('Recorded')}  light-plan ${plan.installed} in board_template. The board has every change of the ${plan.template} template.`,
  );
  if (result.configWritten) out(dim('  wrote .lpm/config.yml'));
  for (const file of result.startersWritten) out(dim(`  wrote .lpm/templates/${file}.md`));
  if (plan.rollups.length) {
    out(`${dim('  move the gated parents with')} ${cyan('lpm check --fix')}`);
  }
  if (plan.gaps.length) {
    out(`${red('  a remote refuses to open until each new status is mapped:')} ${plan.gaps.join(', ')}`);
  }
  return 0;
}

export function run(args: string[]): number {
  const [sub, ...rest] = args;
  if (sub === 'update') return runUpdate(rest);
  if (sub === undefined) throw new BoardError('Name a subcommand', ['lpm board update']);
  throw new BoardError(`Unknown subcommand "lpm board ${sub}"`, ['lpm board update']);
}
