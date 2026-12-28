/**
 * Condition checks that outlive one tool call.
 *
 * A check can run a test suite for minutes, and many MCP clients stop waiting
 * after 60 seconds. A tool therefore waits a limited time. After that it
 * replies that the check is running, and the check continues. The next call of
 * the same tool for the same issue joins that check and returns its result.
 *
 * One server has one table. The checks run one after the other, because they
 * all run in one workspace, and two test suites in one folder can disturb each
 * other.
 */
export const CHECK_WAIT_MS = 45_000;

/** How long a result that nobody asked for stays. An older one says nothing about the project of today. */
const KEEP_RESULT_MS = 10 * 60_000;

export type Waited<T> = { done: true; value: T } | { done: false };

interface Job {
  work: Promise<unknown>;
  /** When the work ended, or null while it runs. */
  endedAt: number | null;
}

export class ConditionJobs {
  readonly #jobs = new Map<string, Job>();
  #last: Promise<unknown> = Promise.resolve();

  constructor(private readonly waitMs: number = CHECK_WAIT_MS) {}

  /** True when a check with this key runs, or ended and nobody has its result yet. */
  has(key: string): boolean {
    const job = this.#jobs.get(key);
    if (job?.endedAt != null && Date.now() - job.endedAt > KEEP_RESULT_MS) {
      this.#jobs.delete(key);
      return false;
    }
    return job !== undefined;
  }

  /**
   * Start `work`, or join the check that has this key, and wait for the result
   * for a limited time. A result, and a failure, is handed out one time.
   */
  async run<T>(key: string, work: () => Promise<T>): Promise<Waited<T>> {
    if (!this.has(key)) {
      const started = this.#last.then(work);
      const job: Job = { work: started, endedAt: null };
      const end = (): void => {
        job.endedAt = Date.now();
      };
      // Also the handler of a failure that no later call asks for.
      this.#last = started.then(end, end);
      this.#jobs.set(key, job);
    }
    const job = this.#jobs.get(key)!;
    let timer: NodeJS.Timeout | undefined;
    const limit = new Promise<Waited<T>>((resolve) => {
      timer = setTimeout(() => resolve({ done: false }), this.waitMs);
    });
    try {
      const waited = await Promise.race([
        job.work.then((value): Waited<T> => ({ done: true, value: value as T })),
        limit,
      ]);
      if (waited.done) this.#forget(key, job);
      return waited;
    } catch (error) {
      this.#forget(key, job);
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  #forget(key: string, job: Job): void {
    if (this.#jobs.get(key) === job) this.#jobs.delete(key);
  }
}

/** What a tool replies while a check runs. */
export function runningReply(id: string, again: string): Record<string, unknown> {
  return {
    issue: id,
    running: true,
    note: `The conditions of ${id} are still running. ${again}`,
  };
}
