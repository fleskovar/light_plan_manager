// `npm run build`: render the APM packages that `lpm apm install` hands to apm.
//
//   dist/apm/any/<package>      without the tools list of each agent
//   dist/apm/claude/<package>   with the tools list, for Claude Code only
//
// apm.yml of a project records the path of one of these folders, so they ship
// in the npm package and keep their place across releases. See docs/apm.md.
import { rmSync } from 'node:fs';
import { renderApmPackages, shippedPackagesDir } from '../dist/cli/commands/apm/package.js';

rmSync(shippedPackagesDir(), { recursive: true, force: true });
for (const tools of [false, true]) renderApmPackages(shippedPackagesDir(tools), { tools });
