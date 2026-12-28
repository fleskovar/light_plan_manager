import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { VerifyResult } from '../../core/index.js';
import {
  BoardError,
  checkConditions,
  findIssue,
  removeCondition,
  saveCondition,
} from '../../core/index.js';
import type { ConditionInputDto, ConditionReportDto } from '../../shared/index.js';
import { CONDITION_KINDS, describeCondition } from '../../shared/index.js';
import { runningReply } from '../condition-jobs.js';
import type { BoardContext } from '../context.js';
import { guard, json } from '../reply.js';

/**
 * Completion conditions: what must be true before an issue closes. The tools
 * are thin callers of `operations/conditions.ts`, like `lpm conditions`.
 *
 * Three rules differ from the CLI, because the agent that uses these tools is
 * also the one that the conditions check:
 *
 * - `save_condition` never approves a command. A person does.
 * - The conditions of an issue cannot change after its work started.
 * - No tool overrides a condition.
 */
export function registerConditionTools(server: McpServer, context: BoardContext): void {
  if (context.readOnly) return;

  server.registerTool(
    'save_condition',
    {
      title: 'Add or change a completion condition',
      description:
        'Give an issue a condition that must pass before it closes. Kinds: `files` (matching ' +
        'files must change, or must not change), `command` (a command ends with exit code 0) ' +
        'and `measure` (a command prints one number that must be in the limits). Files and ' +
        '`increases_by` compare with the start of the work. Write the conditions before the ' +
        'work starts: this tool refuses a change after that. Example: "add 3 tests" is ' +
        '`{ kind: "measure", run: "<command that counts the tests>", increases_by: 3 }`. A ' +
        'command waits for a person to approve it, and the issue cannot start until then. ' +
        'With `use`, the condition takes a definition from the key `conditions` of ' +
        '`.lpm/config.yml`, and `run` and `kind` must be absent. With `replace: true` the ' +
        'tool replaces the whole existing condition.',
      inputSchema: {
        issue: z.string(),
        replace: z.boolean().optional(),
        id: z.string().describe('Lower-case letters, digits, "-" and "_". Unique on the issue'),
        title: z.string().optional().describe('What the condition is for, in a few words'),
        use: z.string().optional().describe('The name of a definition in .lpm/config.yml'),
        kind: z.enum(CONDITION_KINDS).optional().describe('Required without `use`'),
        changed: z.array(z.string()).optional().describe('files: path patterns that must change'),
        unchanged: z.array(z.string()).optional().describe('files: path patterns that must not change'),
        run: z.string().optional().describe('command, measure: a shell command, run in the project folder'),
        timeout: z.number().int().positive().optional().describe('Seconds the command may run (default 300)'),
        increases_by: z
          .number()
          .optional()
          .describe('measure: how much the number must increase. 0 means that it must not decrease'),
        at_least: z
          .number()
          .optional()
          .describe('measure: the smallest number that passes. files: how many files must change (default 1)'),
        at_most: z.number().optional().describe('measure: the largest number that passes'),
      },
    },
    guard((args) => {
      context.assertWritable();
      const { issue, replace, ...input } = args;
      const result = saveCondition(context.board(), issue, input as ConditionInputDto, {
        as: replace ? 'update' : 'create',
        approve: false,
        beforeStart: true,
      });
      return json({
        issue: result.issue.id,
        condition: result.condition.id,
        requires: describeCondition(result.condition),
        approved: result.approved,
        note: result.approved
          ? undefined
          : `The command waits for approval. Ask a person to run "lpm conditions approve ${result.issue.id} ${result.condition.id}".`,
      });
    }),
  );

  server.registerTool(
    'remove_condition',
    {
      title: 'Remove a completion condition',
      description: 'Delete one condition of an issue. It refuses after the work on the issue started.',
      inputSchema: { issue: z.string(), condition: z.string() },
    },
    guard((args) => {
      context.assertWritable();
      const issue = removeCondition(context.board(), args.issue, args.condition, { beforeStart: true });
      return json({ issue: issue.id, removed: args.condition });
    }),
  );

  server.registerTool(
    'check_conditions',
    {
      title: 'Check the completion conditions',
      description:
        'Run the conditions of an issue and return the result of each one. It never closes the ' +
        'issue, so use it during the work. `finish_task` runs the same check. A slow check ' +
        'replies `running: true` after about 45 seconds. Then call this tool again to get the result.',
      inputSchema: { id: z.string() },
    },
    guard(async (args) => {
      context.assertWritable();
      const board = context.board();
      const issue = findIssue(board, args.id);
      if (!issue) throw new BoardError(`No issue with id "${args.id}"`);
      const waited = await context.conditionJobs.run(`check:${issue.id}`, () =>
        checkConditions(context.board(), issue, { by: context.authorName(board) }),
      );
      return json(waited.done ? reportReply(waited.value) : runningReply(issue.id, 'Call `check_conditions` again.'));
    }),
  );
}

/** A report as an agent reads it: the outcomes, and what to do about a command that waits. */
export function reportReply(report: ConditionReportDto): Record<string, unknown> {
  const waits = report.conditions.some((outcome) => outcome.result === 'approval');
  return {
    ...report,
    ...(waits ? { note: `Ask a person to run "lpm conditions approve ${report.issue}".` } : {}),
  };
}

/** What a tool says about an issue that it closed without `finish_task`. */
export function verifyReply(result: VerifyResult): Record<string, unknown> {
  return { outcome: result.outcome, status: result.status, ...reportReply(result.report) };
}
