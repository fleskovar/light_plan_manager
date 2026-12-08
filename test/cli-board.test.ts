import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

/**
 * `lpm board update` against the built CLI: the plan, the release notes link,
 * the refusal without a terminal, and the write with `--yes`. The rules of the
 * update are tested in `test/board-update.test.ts`.
 */
const CLI = fileURLToPath(new URL('../dist/cli/index.js', import.meta.url));
const OLD_SCRUM = fileURLToPath(new URL('./fixtures/board-update/scrum-0.1.11.yml', import.meta.url));
const OLD_BLANK = fileURLToPath(new URL('./fixtures/board-update/blank-0.1.11.yml', import.meta.url));

const dirs: string[] = [];

afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

function lpm(cwd: string, ...args: string[]): { status: number; stdout: string; stderr: string } {
  // stdin is not a terminal here, so the command cannot ask.
  const result = spawnSync(process.execPath, [CLI, ...args], {
    cwd,
    encoding: 'utf8',
    input: '',
    env: { ...process.env, NO_COLOR: '1', LPM_BOARD_PATH: '' },
  });
  return { status: result.status ?? 0, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

describe('lpm board update', () => {
  it('shows the plan, refuses to write without --yes, and writes with --yes', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'lpm-cli-board-'));
    dirs.push(dir);
    expect(lpm(dir, 'init', '--template', OLD_SCRUM, '--prefix', 'LP', '--no-git').status).toBe(0);
    const config = path.join(dir, '.lpm', 'config.yml');
    const before = readFileSync(config, 'utf8');

    const check = lpm(dir, 'board', 'update', '--check');
    expect(check.status).toBe(0);
    expect(check.stdout).toContain('scrum (detected from the issue types)');
    expect(check.stdout).toContain('/CHANGELOG.md');
    expect(check.stdout).toContain('review-gate (0.1.12)');
    expect(check.stdout).toContain('+ review/default');

    const refused = lpm(dir, 'board', 'update');
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain('the update needs a confirmation');
    expect(readFileSync(config, 'utf8')).toBe(before);

    const written = lpm(dir, 'board', 'update', '--yes');
    expect(written.status).toBe(0);
    expect(written.stdout).toContain('Updated');
    expect(readFileSync(config, 'utf8')).toContain('rollup: review');

    const again = lpm(dir, 'board', 'update');
    expect(again.status).toBe(0);
    expect(again.stdout).toContain('Up to date');
  });

  it('asks before it writes only the record, as for any other change', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'lpm-cli-board-'));
    dirs.push(dir);
    expect(lpm(dir, 'init', '--template', OLD_BLANK, '--prefix', 'LP', '--no-git').status).toBe(0);
    const config = path.join(dir, '.lpm', 'config.yml');
    const before = readFileSync(config, 'utf8');

    const refused = lpm(dir, 'board', 'update');
    expect(refused.stdout).toContain('none -> blank');
    expect(refused.status).toBe(1);
    expect(readFileSync(config, 'utf8')).toBe(before);

    const written = lpm(dir, 'board', 'update', '--yes');
    expect(written.status).toBe(0);
    expect(written.stdout).toContain('Recorded');
    expect(readFileSync(config, 'utf8')).toContain('board_template:\n  name: blank');
  });

  it('names its subcommand', () => {
    expect(lpm(os.tmpdir(), 'board', 'nope').stderr).toContain('Unknown subcommand "lpm board nope"');
  });
});
