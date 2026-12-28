import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { z } from 'zod';
import { BoardError } from '../../../core/index.js';
import { assetsDir } from '../agent/assets.js';

/**
 * The definitions of the APM packages: `assets/apm/<name>.yml`.
 *
 * `assets/` is the only copy of the agents and skills. A definition selects the
 * assets of a package and holds the manifest fields that a person chooses.
 * What belongs to one package and to no harness, such as its MCP server file,
 * is in the folder `assets/apm/<name>/`. `package.ts` renders the result.
 *
 * @see docs/apm.md
 */

const definitionSchema = z
  .object({
    name: z.string().regex(/^[a-z][a-z0-9-]*$/, 'must be lower-kebab-case'),
    description: z.string().min(1),
    /** Write the list of the carried assets as `<context>.instructions.md`. */
    context: z.string().regex(/^\d\d-[a-z0-9-]+$/, 'must look like 10-name').optional(),
    /** `.gitignore`-style patterns that select files of `assets/`. */
    files: z.array(z.string().min(1)).min(1),
  })
  .strict();

export type PackageDefinition = z.infer<typeof definitionSchema>;

/** The folder of the definitions and their shipped files: `assets/apm/`. */
export function definitionsDir(): string {
  return path.join(assetsDir(), 'apm');
}

function parseDefinition(text: string, expected: string, where: string): PackageDefinition {
  let doc: unknown;
  try {
    doc = YAML.parse(text);
  } catch (error) {
    throw new BoardError(`${where} is not valid YAML`, [(error as Error).message]);
  }
  const parsed = definitionSchema.safeParse(doc);
  if (!parsed.success) {
    throw new BoardError(
      `${where} is not a valid package definition`,
      parsed.error.issues.map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`),
    );
  }
  if (parsed.data.name !== expected) {
    throw new BoardError(`${where} declares name "${parsed.data.name}"`, [
      "A package's name has to match its file name.",
    ]);
  }
  return parsed.data;
}

/** Every package definition that light-plan ships, in file order. */
export function loadDefinitions(): PackageDefinition[] {
  const dir = definitionsDir();
  let names: string[];
  try {
    names = readdirSync(dir).filter((name) => name.endsWith('.yml')).sort();
  } catch (error) {
    throw new BoardError(`Cannot read the package definitions in ${dir}`, [
      (error as Error).message,
      'This package looks incomplete; reinstall light-plan.',
    ]);
  }
  return names.map((name) => {
    const file = path.join(dir, name);
    return parseDefinition(readFileSync(file, 'utf8'), path.basename(name, '.yml'), file);
  });
}

export interface PackageInfo {
  version: string;
  author?: string;
  license?: string;
}

export function packageInfo(): PackageInfo {
  const file = path.join(assetsDir(), '..', 'package.json');
  const pkg = JSON.parse(readFileSync(file, 'utf8')) as Partial<PackageInfo>;
  if (!pkg.version) throw new BoardError(`${file} has no version`);
  return { version: pkg.version, author: pkg.author, license: pkg.license };
}

/** Every file under `dir`, relative to it, with forward slashes. */
export function filesUnder(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .filter((entry) => statSync(path.join(dir, entry)).isFile())
    .map((entry) => entry.split(path.sep).join('/'))
    .sort();
}
