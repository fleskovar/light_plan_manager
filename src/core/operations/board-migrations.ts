import { Scalar, isMap, isScalar, isSeq } from 'yaml';
import type { Document, Pair, YAMLMap, YAMLSeq } from 'yaml';
import type { BoardConfig, StatusDef } from '../model/types.js';

/**
 * The changes that `lpm board update` makes to `.lpm/config.yml`.
 *
 * Each `BoardMigration` brings one change of a built-in template to a board
 * that was created from an older version of the template. The change is
 * copied from the built-in template of the installed version, with its
 * comments, so a migration names only what to copy and where to put it.
 *
 * A migration reads the board config and decides by itself whether the board
 * needs the change. It does not read the version in the key
 * `board_template`. So a board that a person already changed by hand gets
 * nothing, and running the update twice changes nothing the second time.
 *
 * `apply` changes the yaml document in place and returns one line for each
 * step. It returns no lines when the board has the change already. It throws
 * `MigrationSkipped` when the board lacks something that the change needs.
 * `planBoardUpdate` in `board-update.ts` runs `apply` on a copy of the
 * document, parses the result again, and keeps the copy only when the result
 * is valid. So a migration is applied whole or not at all.
 *
 * To add a migration: append it to `BOARD_MIGRATIONS`, add its version to
 * `CHANGELOG.md`, and extend `test/board-update.test.ts`. @see docs/board-updates.md
 */

/** Thrown by `BoardMigration.apply` when the board lacks something that the change needs. */
export class MigrationSkipped extends Error {}

export interface MigrationContext {
  /** The board config. `apply` changes it in place. */
  doc: Document;
  /** The board config before this migration, parsed. */
  config: BoardConfig;
  /** The built-in template of the installed version. Read it, never change it. */
  shipped: Document;
  /** The built-in template of the installed version, parsed. */
  shippedConfig: BoardConfig;
}

export interface BoardMigration {
  /** A stable name, for example `review-gate`. */
  id: string;
  /** The light-plan version that shipped the change. `CHANGELOG.md` has a heading for it. */
  since: string;
  /** The built-in templates that have the change. */
  templates: readonly string[];
  /** One sentence for the list of changes. */
  summary: string;
  apply(context: MigrationContext): string[];
}

// -- the yaml document -------------------------------------------------------

function keyOf(pair: Pair): string {
  return String(isScalar(pair.key) ? pair.key.value : pair.key);
}

function mapAt(doc: Document, path: string[]): YAMLMap | null {
  const node = doc.getIn(path, true);
  return isMap(node) ? node : null;
}

function seqAt(doc: Document, path: string[]): YAMLSeq | null {
  const node = doc.getIn(path, true);
  return isSeq(node) ? node : null;
}

function pairIn(map: YAMLMap | null, key: string): Pair | undefined {
  return map?.items.find((pair) => keyOf(pair) === key);
}

/** The position of the status `id` in the sequence `statuses`, or -1. */
function statusIndex(statuses: YAMLSeq, id: string): number {
  return statuses.items.findIndex((item) => isMap(item) && item.get('id') === id);
}

/**
 * Copy the pair `key` of the shipped map into the board map, with its comment.
 * The pair goes after the key that comes before it in the shipped map. When
 * the board map lacks that key, the pair goes first.
 */
function copyPair(from: YAMLMap, to: YAMLMap, key: string): void {
  const index = from.items.findIndex((pair) => keyOf(pair) === key);
  const pair = from.items[index]!.clone();
  const previous = index > 0 ? keyOf(from.items[index - 1]!) : null;
  const at = previous === null ? -1 : to.items.findIndex((entry) => keyOf(entry) === previous);
  to.items.splice(at + 1, 0, pair);
}

/** The words for the flags of a status, for a reason. */
function flags(status: Pick<StatusDef, 'active' | 'terminal'>): string {
  if (status.terminal) return 'terminal';
  return status.active ? 'active' : 'neither active nor terminal';
}

// -- the migrations ----------------------------------------------------------

/** Add an issue type of the shipped template beside one of its siblings in the hierarchy. */
function addIssueType(type: string): BoardMigration['apply'] {
  return ({ doc, config, shipped, shippedConfig }) => {
    if (config.issue_types[type]) return [];
    const shippedTypes = mapAt(shipped, ['issue_types']);
    const types = mapAt(doc, ['issue_types']);
    if (!shippedTypes || !pairIn(shippedTypes, type) || !types) {
      throw new MigrationSkipped('The config has no map issue_types.');
    }
    const siblings = (shippedConfig.hierarchy.find((level) => level.includes(type)) ?? []).filter(
      (name) => name !== type,
    );
    const hierarchy = seqAt(doc, ['hierarchy']);
    const level = hierarchy?.items.findIndex((item) =>
      isSeq(item)
        ? item.items.some((entry) => siblings.includes(String(isScalar(entry) ? entry.value : entry)))
        : siblings.includes(String(isScalar(item) ? item.value : item)),
    );
    if (!hierarchy || level === undefined || level < 0) {
      throw new MigrationSkipped(`The hierarchy has no level with ${siblings.join(' or ')}.`);
    }
    const item = hierarchy.items[level];
    if (isSeq(item)) {
      item.items.push(new Scalar(type));
    } else {
      const seq = doc.createNode([String(isScalar(item) ? item.value : item), type]) as YAMLSeq;
      seq.flow = true;
      hierarchy.items[level] = seq;
    }
    copyPair(shippedTypes, types, type);
    const [sibling] = siblings.filter((name) => config.issue_types[name]);
    return [
      `add the issue type ${type}, with its attributes and the layout of its body`,
      `add ${type} to the hierarchy level of ${sibling ?? siblings[0]}`,
    ];
  };
}

/** Copy the review gate of the shipped template: its review statuses and the key `rollup`. */
function addReviewGate({ doc, config, shipped, shippedConfig }: MigrationContext): string[] {
  // A board that has any part of a gate was set up by a person. Its gate is theirs.
  const hasGate =
    config.statuses.some((status) => status.review === true) ||
    Object.values(config.issue_types).some((type) => type.rollup !== undefined);
  if (hasGate) return [];

  const statuses = seqAt(doc, ['statuses']);
  const shippedStatuses = seqAt(shipped, ['statuses']);
  if (!statuses || !shippedStatuses) throw new MigrationSkipped('The config has no list statuses.');

  // The types first: a board without any of them needs no statuses either.
  const gated = Object.entries(shippedConfig.issue_types)
    .filter(([, type]) => type.rollup === 'review')
    .map(([name]) => name)
    .filter((name) => config.issue_types[name] && config.issue_types[name]!.atomic !== true);
  if (!gated.length) {
    const names = Object.entries(shippedConfig.issue_types)
      .filter(([, type]) => type.rollup === 'review')
      .map(([name]) => name);
    throw new MigrationSkipped(`The board has none of the issue types ${names.join(', ')}, or each of them is atomic.`);
  }

  const steps: string[] = [];
  let commented = false;
  for (const status of shippedConfig.statuses.filter((entry) => entry.review === true)) {
    const existing = config.statuses.find((entry) => entry.id === status.id);
    if (existing) {
      if (flags(existing) !== flags(status)) {
        throw new MigrationSkipped(
          `The status ${status.id} is ${flags(existing)}, and the review gate needs it ${flags(status)}.`,
        );
      }
      (statuses.items[statusIndex(statuses, status.id)] as YAMLMap).set('review', true);
      steps.push(`mark the status ${status.id} as a review status`);
      continue;
    }
    const position = shippedConfig.statuses.indexOf(status);
    const previous = shippedConfig.statuses[position - 1];
    const at = previous ? statusIndex(statuses, previous.id) : -1;
    if (!previous || at < 0) {
      throw new MigrationSkipped(`The board has no status ${previous?.id ?? '(none)'} to put ${status.id} after.`);
    }
    const node = (shippedStatuses.items[statusIndex(shippedStatuses, status.id)] as YAMLMap).clone() as YAMLMap;
    if (!commented) {
      node.commentBefore = ' `review: true` marks the statuses of the review gate. See docs/reviews.md.';
      commented = true;
    }
    statuses.items.splice(at + 1, 0, node);
    steps.push(`add the status ${status.id} (${status.label}) after ${previous.id}`);
  }

  for (const name of gated) {
    const from = mapAt(shipped, ['issue_types', name]);
    const to = mapAt(doc, ['issue_types', name]);
    if (!from || !to) throw new MigrationSkipped(`The issue type ${name} is not a map.`);
    copyPair(from, to, 'rollup');
    steps.push(`set rollup: review on the issue type ${name}`);
  }
  return steps;
}

/**
 * Every migration, oldest first. `planBoardUpdate` runs them in this order on
 * a board created from one of their `templates`.
 */
export const BOARD_MIGRATIONS: readonly BoardMigration[] = [
  {
    id: 'consultation-type',
    since: '0.1.12',
    templates: ['scrum'],
    summary: 'The issue type consultation holds questions for a senior developer, with options and an answer form.',
    apply: addIssueType('consultation'),
  },
  {
    id: 'review-gate',
    since: '0.1.12',
    templates: ['scrum', 'kanban'],
    summary:
      'A parent of a gated type waits for review when every issue inside it is finished, and the queue offers the review to its assignee.',
    apply: addReviewGate,
  },
];
