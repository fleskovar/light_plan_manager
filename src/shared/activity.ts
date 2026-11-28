/**
 * The line that opens the activity section at the end of an issue body.
 *
 * `src/core/storage/activity.ts` writes the section and re-exports this
 * constant. It is here so that the readers in this folder, for example
 * `questions.ts`, stop at the same line without importing core.
 */
export const ACTIVITY_MARKER = '<!-- lpm:activity -->';
