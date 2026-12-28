/**
 * Selecting files the way `.gitignore` does.
 *
 * Two callers use it. A rule's `from:` in a harness mapping is matched against
 * paths relative to `assets/`, and the keys `changed` and `unchanged` of a
 * completion condition against paths relative to the project. Both use one
 * pattern or a list of them, and forward slashes. Later patterns win, and a
 * leading `!` excludes — so a list reads top to bottom like a `.gitignore`:
 *
 *   from:
 *     - "skills/**\/*.md"     everything under skills/
 *     - "!skills/_*.md"       except the ones starting with an underscore
 *
 * Supported: `*` (within a segment), `**` (across segments), `?` (one
 * character), a trailing `/` (everything beneath it), a bare name (the file, or
 * everything beneath the directory), and `!` to negate. Deliberately no braces,
 * no character classes and no `[[:alpha:]]` — a pattern language nobody can
 * predict is worse than one that cannot express every case.
 */

/** Turn one pattern (no `!`) into an anchored regular expression. */
function toRegExp(pattern: string): RegExp {
  let source = '';
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index]!;
    if (char === '*') {
      const isDouble = pattern[index + 1] === '*';
      if (isDouble) {
        // `**/` may match nothing at all, so `a/**/b` also matches `a/b`.
        if (pattern[index + 2] === '/') {
          source += '(?:.*/)?';
          index += 2;
        } else {
          source += '.*';
          index += 1;
        }
      } else {
        source += '[^/]*';
      }
      continue;
    }
    if (char === '?') {
      source += '[^/]';
      continue;
    }
    source += char.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${source}$`);
}

interface Rule {
  negated: boolean;
  test: RegExp;
}

function compile(pattern: string): Rule {
  const negated = pattern.startsWith('!');
  let body = (negated ? pattern.slice(1) : pattern).trim();
  // A leading `/` only anchors, and everything here is anchored already.
  if (body.startsWith('/')) body = body.slice(1);
  // `dir/` means everything beneath it. A bare `name` also means the file, so
  // that `Makefile` is not read as an empty directory.
  if (body.endsWith('/')) body += '**';
  else if (!/[*?.]/.test(body)) return { negated, test: new RegExp(`${toRegExp(body).source.slice(0, -1)}(?:/.*)?$`) };
  return { negated, test: toRegExp(body) };
}

/**
 * A matcher over relative paths with forward slashes.
 * With no positive pattern nothing matches — an empty `from:` selects nothing
 * rather than everything, because the destructive reading of a typo should be
 * the harmless one.
 */
export function matcher(patterns: string[]): (relativePath: string) => boolean {
  const rules = patterns.map(compile);
  return (relativePath: string): boolean => {
    const target = relativePath.split('\\').join('/');
    let matched = false;
    for (const rule of rules) {
      if (!rule.test.test(target)) continue;
      matched = !rule.negated;
    }
    return matched;
  };
}
