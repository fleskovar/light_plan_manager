// `make assets`: every shipped asset, harness mapping and APM package loads.
//
// The APM packages are rendered into a temporary folder that is removed again
// whatever happens, which a POSIX `trap` used to arrange.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

function lpm(...args) {
  const result = spawnSync(process.execPath, ['dist/cli/index.js', ...args], { encoding: 'utf8' });
  // Thrown, not exited: process.exit would skip the finally below.
  if (result.status !== 0) throw new Error(`lpm ${args.join(' ')}\n${result.stdout}${result.stderr}`);
}

const packages = mkdtempSync(path.join(tmpdir(), 'lpm-packages-'));
try {
  lpm('agent', '--list');
  lpm('apm', 'build', '--dir', packages);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  rmSync(packages, { recursive: true, force: true });
}
if (process.exitCode) process.exit();
console.log('Assets, harness mappings and APM packages are valid.');
