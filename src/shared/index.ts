/**
 * The contract between the server and the web app.
 *
 * Import-free by design: these modules describe what crosses the wire (`model`),
 * how edits are expressed (`changes`), how the multi-step edits are composed
 * (`plans`), what a saved view holds (`view`), what a board looks like once
 * frozen into a file for a serverless viewer (`static`) and how a failure is
 * reported (`errors`).
 *
 * Twelve single-source rule modules — `period-stance`, `work-unit`,
 * `period-query`, `blocking`, `rollup`, `dependency-rollup`, `cohesion`,
 * `routing`, `template-params`, `library-id`, `questions` and `work-branch` —
 * live here as well. They import nothing outside this folder, so core and the
 * browser both adapt to the same definition and cannot disagree about when a
 * period runs, what counts as a unit of work, where the next period sits, what
 * an issue is waiting on, what status a parent takes from the work inside it,
 * which containers the work inside them puts in order, which part of the plan
 * is already under way, whose queue a piece of work is in, what a registry
 * template asks for, which text names a document of the board library, how the
 * questions and the answers of a consultation are laid out in its body, or which
 * git branch holds the commits of an issue.
 * `actions` defines what an entry of `_actions.md` may hold and how a trigger is
 * described, `action-conditions` the attribute and date tests of a trigger, so the CLI, the MCP tools and the panel use the same words.
 * `conditions` defines what an entry of `_conditions.md` may hold, and `glob` the path patterns that it reads.
 * `condition-gate` tells which issues are unverified and which parents wait because of their conditions.
 * `activity` holds the marker of the activity section that `questions` stops at.
 *
 * Both sides depend on this folder and on nothing of each other's.
 */
export * from './action-conditions.js';
export * from './actions.js';
export * from './activity.js';
export * from './adf.js';
export * from './blocking.js';
export * from './board-config.js';
export * from './changes.js';
export * from './cohesion.js';
export * from './condition-gate.js';
export * from './conditions.js';
export * from './dependency-rollup.js';
export * from './errors.js';
export * from './flag-rollup.js';
export * from './git-sync.js';
export * from './glob.js';
export * from './library-id.js';
export * from './model.js';
export * from './period-stance.js';
export * from './plans/index.js';
export * from './queue-scope.js';
export * from './questions.js';
export * from './questions.js';
export * from './remote-api.js';
export * from './remote-coverage.js';
export * from './remote-readiness.js';
export * from './remote-status.js';
export * from './rollup.js';
export * from './routing.js';
export * from './static.js';
export * from './template-params.js';
export * from './view.js';
export * from './work-branch.js';
export * from './work-unit.js';
