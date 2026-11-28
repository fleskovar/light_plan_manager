import path from 'node:path';
import { parseArgs } from 'node:util';
import type { BoardMergeResult, MergePreference, WorktreeStatus } from '../../core/index.js';
import {
  BoardError,
  copyBoard,
  linkCheckout,
  mergeBoards,
  recordProjectQuietly,
  unlinkCheckout,
  worktreeStatus,
} from '../../core/index.js';
import { bold, cyan, dim, green, out, pad, red, yellow } from '../ui.js';

/**
 * Boards in git worktrees: a link to the board of the main checkout, a copy
 * of that board, and the merge of the copy back. A thin printer over
 * `operations/worktree.ts`.
 */

export const help = `Use the board of the main checkout from a git worktree, or copy a board and merge it back.

Usage
  lpm worktree                              Show how this checkout reaches its board
  lpm worktree link [--to <dir>] [--replace]
                                            Use the board of the main checkout (or <dir>) from here
  lpm worktree unlink                       Remove the link
  lpm worktree copy [--from <dir>] [--to <dir>] [--replace]
                                            Copy the board of the main checkout (or <dir>) into
                                            this checkout (or <dir>)
  lpm worktree merge [--from <dir>] [--into <dir>] [--prefer from|into] [--dry-run]
                                            Bring the changes of a copy back into its source

A git worktree is a second checkout of the same repository. When the
repository does not track .lpm/, a new worktree has no board. Two ways give it
one:

  link   Writes the key \`linked_project\` to <worktree>/.lpm/config.yml. The
         value is the path of the main checkout. Every lpm command, \`lpm mcp\`
         and \`lpm ui\` in the worktree then work on the board of the main
         checkout. A change is in that board at once, and a remote sync or
         git sync of that board includes it.
  copy   Copies the board files into <worktree>/.lpm, without the board's
         .git folder and lock. It writes worktree.json, which names the source
         and holds the SHA-256 digest of each file at the time of the copy.

\`lpm worktree merge\` brings the changes of a copy back. It compares each file
of both boards with worktree.json. A file that only one board changed takes
that board's version. A file that both boards changed is a conflict: the merge
lists it and writes nothing, unless --prefer names the version to keep
("from" is the copy, "into" is the target). An issue that both boards created
with the same id gets a new id in the copy first, in its folder name and in the
text of each file that the copy changed. The merge writes the target board,
takes the larger value of each counter in state.json and renders INDEX.md
again. It also updates worktree.json, so that a second merge brings only the
newer changes.

Defaults
  --to (link)     The main checkout of the git repository
  --from (copy)   The main checkout of the git repository
  --to (copy)     This checkout
  --from (merge)  This checkout
  --into (merge)  The source in worktree.json, else the main checkout

A link refuses a checkout with a board of its own. --replace deletes that
board first, and refuses when worktree.json shows changes that no merge
brought back. A copy refuses a target with a board, and --replace overwrites
it with the same check. local.json and the credentials of a target stay.

Examples
  git worktree add ../shop-login login && cd ../shop-login
  lpm worktree link
  lpm worktree copy
  lpm worktree merge --dry-run
  lpm worktree merge --prefer from`;

function show(): number {
  const status = worktreeStatus(process.cwd());
  printStatus(status);
  return 0;
}

function printStatus(status: WorktreeStatus): void {
  out(`${pad('checkout', 10)}${status.checkout}`);
  if (status.main === null) out(`${pad('main', 10)}${dim('(not in a git repository)')}`);
  else out(`${pad('main', 10)}${status.isMain ? dim('this checkout') : status.main}`);

  const { board } = status;
  if (board.kind === 'link') {
    out(`${pad('board', 10)}${bold('linked')} to ${board.project}`);
    if (status.linked) out(`${pad('', 10)}${dim(status.linked.lpmDir)}`);
    if (status.linkError) out(`${pad('', 10)}${red(status.linkError)}`);
    out(dim(`Remove the link with ${cyan('lpm worktree unlink')}.`));
    return;
  }
  if (board.kind === 'board') {
    if (status.record) {
      out(`${pad('board', 10)}${bold('copy')} of ${status.record.source_project}, in ${board.paths.lpmDir}`);
      const when = status.record.merged_at ? `merged ${status.record.merged_at.slice(0, 10)}` : `copied ${status.record.copied_at.slice(0, 10)}`;
      const changed = status.unmerged.length;
      out(`${pad('', 10)}${dim(`${when}, ${changed} ${changed === 1 ? 'file' : 'files'} changed since`)}`);
      if (changed) out(dim(`Bring the changes back with ${cyan('lpm worktree merge')}.`));
    } else {
      out(`${pad('board', 10)}${bold(board.central ? 'central' : 'local')}  ${board.paths.lpmDir}`);
    }
    return;
  }
  if (status.inherited) {
    out(`${pad('board', 10)}${bold('parent folder')}  ${status.inherited.lpmDir}`);
    out(dim('This checkout has no .lpm folder, and commands here find the board of a folder above it.'));
    return;
  }
  out(`${pad('board', 10)}${dim('none')}`);
  if (!status.isMain) {
    out(dim(`Use the board of the main checkout with ${cyan('lpm worktree link')}, or copy it with ${cyan('lpm worktree copy')}.`));
  }
}

function link(args: string[]): number {
  const { values } = parseArgs({
    args,
    options: { to: { type: 'string' }, replace: { type: 'boolean' } },
    allowPositionals: false,
  });
  const result = linkCheckout(process.cwd(), values.to, { replace: values.replace === true });
  recordProjectQuietly(result.paths);
  out(`${green('Linked')} this checkout to the board of ${bold(result.project)}`);
  out(dim(`  ${result.file} names it. The board is in ${result.paths.lpmDir}`));
  for (const warning of result.warnings) out(`${yellow('warning')} ${warning}`);
  return 0;
}

function unlink(args: string[]): number {
  parseArgs({ args, options: {}, allowPositionals: false });
  const file = unlinkCheckout(process.cwd());
  out(`${green('Removed')} the worktree link ${file}`);
  return 0;
}

function copy(args: string[]): number {
  const { values } = parseArgs({
    args,
    options: { from: { type: 'string' }, to: { type: 'string' }, replace: { type: 'boolean' } },
    allowPositionals: false,
  });
  const result = copyBoard(values.to ?? process.cwd(), values.from, { replace: values.replace === true });
  recordProjectQuietly(result.to);
  out(`${green('Copied')} the board of ${bold(result.from.root)} to ${bold(result.to.lpmDir)}`);
  out(dim(`  ${result.files} files. ${path.join(result.to.lpmDir, 'worktree.json')} records the copy.`));
  out(dim(`  Bring the changes back with ${cyan('lpm worktree merge')}.`));
  for (const warning of result.warnings) out(`${yellow('warning')} ${warning}`);
  return 0;
}

function parsePreference(value: string | undefined): MergePreference | undefined {
  if (value === undefined || value === 'from' || value === 'into') return value;
  throw new BoardError(`Unknown --prefer value "${value}"`, [
    'Use --prefer from to keep the version of the copy, or --prefer into to keep the version of the target.',
  ]);
}

function printMerge(result: BoardMergeResult, prefer: MergePreference | undefined): void {
  for (const rename of result.renames) {
    out(`${pad('renumber', 10)}${rename.from} -> ${bold(rename.to)} ${dim('(both boards created the id)')}`);
  }
  for (const file of result.added) out(`${pad('add', 10)}${file}`);
  for (const file of result.changed) out(`${pad('change', 10)}${file}`);
  for (const file of result.deleted) out(`${pad('delete', 10)}${file}`);
  for (const conflict of result.conflicts) {
    const kept = prefer === 'from' ? 'kept the copy' : prefer === 'into' ? 'kept the target' : null;
    out(`${pad('conflict', 10)}${conflict.path} ${dim(`(${conflict.reason.replace(/-/g, ' ')}${kept ? `, ${kept}` : ''})`)}`);
  }
}

function merge(args: string[]): number {
  const { values } = parseArgs({
    args,
    options: {
      from: { type: 'string' },
      into: { type: 'string' },
      prefer: { type: 'string' },
      'dry-run': { type: 'boolean' },
    },
    allowPositionals: false,
  });
  const prefer = parsePreference(values.prefer);
  const dryRun = values['dry-run'] === true;
  const result = mergeBoards(values.from ?? process.cwd(), values.into, { prefer, dryRun });
  for (const warning of result.warnings) out(`${yellow('warning')} ${warning}`);
  printMerge(result, prefer);

  const count = result.added.length + result.changed.length + result.deleted.length;
  const target = bold(result.into.lpmDir);
  if (result.conflicts.length && !prefer) {
    out(`${red('Not merged')}: ${result.conflicts.length} files changed in both boards. Nothing was written.`);
    out(dim('  Run the merge again with --prefer from (keep the copy) or --prefer into (keep the target).'));
    return 1;
  }
  if (dryRun) {
    out(`${dim('Dry run')}: the merge would write ${count} files into ${target}. Nothing was written.`);
    return 0;
  }
  if (!count && !result.renames.length) {
    out(`${green('Up to date')}: ${target} holds every change of the copy.`);
    return 0;
  }
  out(`${green('Merged')} ${count} files into ${target}`);
  out(dim('  Run `lpm check` in the target to validate the result.'));
  return 0;
}

export function run(args: string[]): number {
  const [subcommand, ...rest] = args;
  if (subcommand === undefined || subcommand === 'status') return show();
  if (subcommand === 'link') return link(rest);
  if (subcommand === 'unlink') return unlink(rest);
  if (subcommand === 'copy') return copy(rest);
  if (subcommand === 'merge') return merge(rest);
  throw new BoardError(`Unknown subcommand "${subcommand}"`, [
    'Use `lpm worktree`, `lpm worktree link`, `lpm worktree unlink`, `lpm worktree copy` or `lpm worktree merge`.',
  ]);
}
