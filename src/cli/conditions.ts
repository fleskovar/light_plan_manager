import { statSync } from 'node:fs';
import path from 'node:path';
import type { LoadedBoard, StartResult, VerifyResult } from '../core/index.js';
import { BoardError, defaultWorkspace, formatConditionReport, isUnverified, verifyClosed } from '../core/index.js';
import type { ConditionReportDto } from '../shared/index.js';
import { bold, cyan, dim, err, green, out, red, reportError, yellow } from './ui.js';

/** What the commands that run completion conditions share. @see docs/conditions.md */

/** The folder that `--workspace` names, or the default one for the current folder. */
export function workspaceOf(board: LoadedBoard, value: string | undefined): string {
  if (value === undefined) return defaultWorkspace(board.paths);
  const folder = path.resolve(value);
  if (!statSync(folder, { throwIfNoEntry: false })?.isDirectory()) {
    throw new BoardError(`--workspace "${value}" is not a folder`);
  }
  return folder;
}

/** Report the failure of work that continues after `run` returned. The exit code of the process becomes 1. */
export function finishLater(work: Promise<void>): number {
  void work.catch((error: unknown) => {
    reportError(error);
    process.exitCode = 1;
  });
  return 0;
}

/** Say which command runs, on stderr, because it can take minutes. */
export function announceCheck(condition: { id: string; run: string | null }, issue: { id: string }): void {
  err(dim(`Running condition ${condition.id} of ${issue.id}: ${condition.run}`));
}

export function printReport(report: ConditionReportDto): void {
  const [first, ...rest] = formatConditionReport(report).split('\n');
  out(report.complete ? green(first!) : red(first!));
  for (const line of rest) out(line);
}

/** What a person has to approve before the conditions of an issue can run here. */
export function approvalHint(report: ConditionReportDto): string | null {
  if (!report.conditions.some((outcome) => outcome.result === 'approval')) return null;
  return `Read the command, then approve it with \`lpm conditions approve ${report.issue}\`.`;
}

/** What `startWork` did about the conditions, beyond the claim itself. */
export function printStart(result: StartResult): void {
  if (result.baselines.length) out(`  baseline  ${dim(`written for ${result.baselines.join(', ')}`)}`);
  for (const problem of result.problems) {
    for (const line of problem.split('\n')) out(`  ${yellow(line)}`);
  }
}

export function printVerified(results: readonly VerifyResult[]): void {
  for (const result of results) {
    const name = `${bold(result.issue)}  ${result.title}`;
    if (result.outcome === 'verified') {
      out(`${green('Verified')} ${name}`);
      continue;
    }
    out(
      result.outcome === 'reverted'
        ? `${red('Reverted')} ${name}  ${dim('->')} ${result.status}`
        : `${yellow('Unverified')} ${name}  ${dim(`is "${result.status}" but counts as open`)}`,
    );
    for (const line of formatConditionReport(result.report).split('\n')) out(line ? `  ${line}` : '');
    const hint = approvalHint(result.report);
    if (hint) out(`  ${hint}`);
  }
}

/**
 * Run the conditions of the issues that a command has just closed. An issue
 * whose conditions fail goes back, and the command then exits with 1. Returns
 * at once when none of `ids` is unverified.
 */
export function verifyAfterWrite(board: LoadedBoard, ids: readonly string[]): number {
  const issues = ids.map((id) => board.byId.get(id)).filter((issue) => issue && isUnverified(board, issue));
  if (!issues.length) return 0;
  return finishLater(
    verifyClosed(board, ids, { revert: true, onStart: announceCheck }).then((results) => {
      out();
      printVerified(results);
      if (results.some((result) => result.outcome !== 'verified')) process.exitCode = 1;
    }),
  );
}

export function checkHint(id: string): string {
  return `${dim('Check them during the work with')} ${cyan(`lpm conditions check ${id}`)}`;
}
