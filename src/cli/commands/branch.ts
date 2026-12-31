import { parseArgs } from 'node:util';
import { BoardError, findIssue, findRegistryTemplate, workBranchOf } from '../../core/index.js';
import { requireBoard } from '../context.js';
import { err, out } from '../ui.js';

export const help = `Print the git branch that holds the commits of an issue: its work branch.

Usage
  lpm branch <issue> [--json]

An issue type can name a branch in .lpm/config.yml:

  issue_types:
    feature:
      branch:
        name: feature/{id}
        base: main

An issue has the branch of the nearest issue with the key: itself, else the
closest ancestor. A story of the feature LP-12 thus has the branch
feature/LP-12. lpm calculates the name each time and stores it nowhere. It
creates, selects and merges no branch, and it runs no git command here.

Options
      --json    Print the name and the base as JSON, or null

An issue without a work branch prints nothing on stdout, and the command ends
with exit code 1. With --json it prints null and ends with exit code 0.

Examples
  lpm branch LP-15
  git switch "$(lpm branch LP-15)"
  lpm branch LP-15 --json`;

export function run(args: string[]): number {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { json: { type: 'boolean' } },
  });
  if (positionals.length !== 1) throw new BoardError('Name one issue', ['Usage: lpm branch <issue> [--json]']);

  const board = requireBoard();
  const id = positionals[0]!;
  const node = findIssue(board, id) ?? findRegistryTemplate(board, id);
  if (!node) throw new BoardError(`No issue with id "${id}"`, [`Ids on this board look like ${board.config.key_prefix}-1.`]);
  const branch = workBranchOf(board, node);
  if (values.json) {
    out(JSON.stringify(branch));
    return 0;
  }
  if (!branch) {
    err(
      node.kind === 'template'
        ? `${node.id} is a template, and only an issue has a work branch.`
        : `${node.id} has no work branch: neither its type nor the type of an ancestor has the key "branch".`,
    );
    return 1;
  }
  out(branch.name);
  return 0;
}
