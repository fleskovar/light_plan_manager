import { BoardError, settleAutoActions } from '../core/index.js';
import type { ActionRunDto } from '../shared/index.js';

/**
 * What a tool hands back.
 *
 * Every result is text, and data results are compact JSON inside it. That is
 * the shape every MCP client understands, and an agent reads JSON perfectly
 * well — declaring an output schema per tool would double the size of this
 * server for no gain the model can use.
 */
export interface ToolReply {
  content: { type: 'text'; text: string }[];
  isError?: boolean;
  [key: string]: unknown;
}

export function text(message: string): ToolReply {
  return { content: [{ type: 'text', text: message }] };
}

export function json(value: unknown): ToolReply {
  return text(JSON.stringify(value, null, 2));
}

/**
 * Report a refusal to the model rather than throwing.
 *
 * A `BoardError` is the engine explaining what is wrong and often how to fix
 * it, which is exactly what an agent needs to try again. Losing the hints in a
 * transport-level error would leave it guessing.
 */
export function failure(error: unknown): ToolReply {
  const message = error instanceof Error ? error.message : String(error);
  const details = error instanceof BoardError ? error.details : [];
  return {
    content: [{ type: 'text', text: [message, ...details].join('\n') }],
    isError: true,
  };
}

/**
 * The auto actions that a write fired, as a second block of the reply. The
 * agent reads a prompt there as an instruction, and a command that waits for
 * approval as something to ask a person about.
 */
function withAutoRuns(reply: ToolReply, runs: ActionRunDto[]): ToolReply {
  if (!runs.length) return reply;
  const lines = runs.map((run) => {
    const head = `- ${run.issue} ${run.action} (${run.title}): ${run.outcome === 'approval' ? 'waits for a person to approve its command' : run.outcome}`;
    const code = run.exitCode === null ? '' : `, exit ${run.exitCode}`;
    const delivered = run.prompt && run.outcome !== 'approval' && run.outcome !== 'taken';
    const prompt = delivered ? `\n  Prompt: ${run.prompt}` : '';
    return `${head}${code}${prompt}`;
  });
  return {
    ...reply,
    content: [...reply.content, { type: 'text', text: `This change fired auto actions:\n${lines.join('\n')}` }],
  };
}

/**
 * Wrap a tool body so every failure comes back as a readable message, and so
 * the reply of a write names the auto actions that the write fired.
 */
export function guard<A>(run: (args: A) => ToolReply | Promise<ToolReply>) {
  return async (args: A): Promise<ToolReply> => {
    try {
      const reply = await run(args);
      return withAutoRuns(reply, await settleAutoActions());
    } catch (error) {
      return failure(error);
    }
  };
}
