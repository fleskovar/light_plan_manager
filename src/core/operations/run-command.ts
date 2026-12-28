import type { ChildProcess } from 'node:child_process';
import { spawn } from 'node:child_process';

/**
 * Running one shell command for a board: the command of an action
 * (`action-runner.ts`) or of a completion condition (`conditions.ts`). The
 * caller checks that a person approved the command.
 */

/** The last part of a command's output that a run keeps. */
export const ACTION_OUTPUT_LIMIT = 8_000;

export interface CommandResult {
  exitCode: number | null;
  /** The last part of stdout and stderr, in the order they arrived. */
  output: string;
  /** The last part of stdout alone. */
  stdout: string;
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
    let stdout = '';
    let timedOut = false;
    let settled = false;
    const keep = (chunk: Buffer): void => {
      output = (output + chunk.toString('utf8')).slice(-ACTION_OUTPUT_LIMIT);
    };
    const keepStdout = (chunk: Buffer): void => {
      keep(chunk);
      stdout = (stdout + chunk.toString('utf8')).slice(-ACTION_OUTPUT_LIMIT);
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
      resolve({ exitCode: null, output: '', stdout: '', error: (error as Error).message });
      return;
    }
    let grace: NodeJS.Timeout | undefined;
    const timer = setTimeout(() => {
      timedOut = true;
      stopTree(child);
      grace = setTimeout(() => finish({ exitCode: null, output, stdout, error: stopped() }), STOP_GRACE_MS);
    }, options.timeout * 1000);
    child.stdout?.on('data', keepStdout);
    child.stderr?.on('data', keep);
    child.on('error', (error) => finish({ exitCode: null, output, stdout, error: error.message }));
    child.on('close', (code) => finish({ exitCode: timedOut ? null : code, output, stdout, error: timedOut ? stopped() : null }));
  });
}
