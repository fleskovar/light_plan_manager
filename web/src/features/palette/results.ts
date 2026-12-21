import { matchScore, type SearchHit } from '$features/canvas/search.js';
import { PATH_JOIN, type Command } from './commands.js';

/** One line of the command bar. */
export type PaletteResult =
  | { kind: 'ticket'; hit: SearchHit }
  | { kind: 'command'; command: Command };

/** The character that limits the command bar to commands when the text starts with it. */
export const COMMANDS_ONLY = '>';

/** The largest number of commands that a query lists. An empty query lists all of them. */
export const COMMAND_LIMIT = 8;

/** The part of the text that the command bar searches for, and whether tickets take part. */
export function parseQuery(text: string): { query: string; tickets: boolean } {
  const trimmed = text.trim();
  if (trimmed.startsWith(COMMANDS_ONLY)) {
    return { query: trimmed.slice(COMMANDS_ONLY.length).trim(), tickets: false };
  }
  return { query: trimmed, tickets: true };
}

/**
 * How well a command matches, lowest first, on the scale of `matchScore`. The
 * query matches the path of the command, with or without the name of its menu.
 * The `›` between the steps counts as a space, so `status done` finds
 * `Change status › Done`.
 */
export function commandScore(command: Command, query: string): number | null {
  const path = command.label.replaceAll(PATH_JOIN, ' ');
  return matchScore('', path, query) ?? matchScore('', `${command.group} ${path}`, query);
}

/**
 * The lines for `text`. `search` returns the matching tickets, best first.
 *
 * An empty text lists every command in the order of the menus. With a query,
 * the tickets and the commands are two groups. The group that holds the best
 * match comes first, and the tickets come first when both match equally well.
 */
export function paletteResults(
  text: string,
  commands: readonly Command[],
  search: (query: string) => readonly SearchHit[],
): PaletteResult[] {
  const { query, tickets } = parseQuery(text);
  const asResult = (command: Command): PaletteResult => ({ kind: 'command', command });
  if (!query) return commands.map(asResult);

  const scored = commands
    .flatMap((command) => {
      const score = commandScore(command, query);
      return score === null ? [] : [{ command, score }];
    })
    // The sort is stable, so equal matches keep the order of the menus.
    .sort((a, b) => a.score - b.score)
    .slice(0, COMMAND_LIMIT);
  const hits = tickets ? search(query) : [];

  const found = scored.map(({ command }) => asResult(command));
  const listed = hits.map((hit): PaletteResult => ({ kind: 'ticket', hit }));
  const best = hits[0];
  const bestHit = best ? (matchScore(best.id, best.title, query) ?? Infinity) : Infinity;
  const bestCommand = scored[0]?.score ?? Infinity;
  return bestCommand < bestHit ? [...found, ...listed] : [...listed, ...found];
}
