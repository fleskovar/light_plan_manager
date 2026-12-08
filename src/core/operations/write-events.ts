import type { BoardPaths } from '../storage/paths.js';

/**
 * The notice that a write to a board finished.
 *
 * `withBoardWrite` calls `noteBoardWritten` once for each outermost write that
 * succeeded, after the board lock is released. A nested write (an operation
 * built from operations) gives one notice. The action runner listens, so that
 * an auto action runs after a write from the CLI, the MCP server or `lpm ui`
 * through one code path. @see action-runner.ts
 *
 * The runner records its own run state with `muteWriteNotes`, because a notice
 * for that write would start another pass over the actions it just ran.
 */
type Listener = (paths: BoardPaths) => void;

const listeners = new Set<Listener>();
let muted = 0;

/** Call `listener` after each outermost write. Returns the function that removes it. */
export function onBoardWritten(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function noteBoardWritten(paths: BoardPaths): void {
  if (muted > 0) return;
  for (const listener of listeners) {
    try {
      listener(paths);
    } catch {
      // A listener never fails the write that it heard about.
    }
  }
}

/**
 * Run `write` with no notice. `write` is synchronous, so a write of another
 * caller cannot start while the notices are muted.
 */
export function muteWriteNotes<T>(write: () => T): T {
  muted += 1;
  try {
    return write();
  } finally {
    muted -= 1;
  }
}
