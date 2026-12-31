import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import {
  boardActions,
  readIssueActions,
  requireHolder,
  removeAction,
  resetAction,
  runActions,
  saveAction,
} from '../../core/index.js';
import { ACTION_FOLDERS, ACTION_MATCHES, ACTION_MODES, ACTION_RELATIONS, DATE_OPERATORS } from '../../shared/index.js';
import { emptyIssueActions, toBoardActions, toIssueActions } from '../../sync/index.js';
import type { BoardContext } from '../context.js';
import { guard, json } from '../reply.js';

/**
 * Actions: the commands and prompts an issue fires once, when a condition on
 * the board holds. The tools are thin callers of `operations/actions.ts` and
 * `operations/action-runner.ts`, like `lpm actions`.
 *
 * One rule differs from the CLI. `save_action` never approves a command,
 * because an approval says that a person read the command. An action that an
 * agent adds with a command waits until a person runs `lpm actions approve` or
 * presses Approve in the web app.
 */
export function registerActionTools(server: McpServer, context: BoardContext): void {
  const scalar = z.union([z.string(), z.number(), z.boolean()]);
  const valueTest = z.union([
    scalar,
    z.array(scalar),
    z
      .object({
        in: z.array(scalar).optional(),
        not_in: z.array(scalar).optional(),
        gt: z.number().optional(),
        gte: z.number().optional(),
        lt: z.number().optional(),
        lte: z.number().optional(),
        contains: scalar.optional(),
        set: z.boolean().optional(),
      })
      .strict(),
  ]);
  const dateRef = z.string().describe('YYYY-MM-DD, today, today+N or today-N (days)');
  const dateTest = z.union([
    dateRef,
    z.object(Object.fromEntries(DATE_OPERATORS.map((operator) => [operator, dateRef.optional()]))).strict(),
  ]);

  const actionInput = {
    id: z.string().describe('Lower-case letters, digits, "-" and "_". Unique on the issue.'),
    title: z.string().optional().describe('What the action does, in a few words'),
    mode: z.enum(ACTION_MODES).optional().describe('manual (default): fires only with run_actions. auto: also fires after each write'),
    when: z
      .object({
        source: z
          .union([z.enum(ACTION_RELATIONS), z.array(z.string())])
          .optional()
          .describe('The issues the trigger reads: a relation to the holder (default self), or issue ids'),
        status: z.array(z.string()).optional().describe('Status ids. A source issue meets the trigger in one of them'),
        flag: z.array(z.string()).optional().describe('Flag reasons (blocked, paused, help) or ["any"]'),
        attributes: z
          .record(z.string(), valueTest)
          .optional()
          .describe(
            'Attribute name -> a value or a list (equals one of them), or a mapping of in, not_in, gt, gte, lt, lte, contains, set. Example: { "priority": ["high"], "story_points": { "gte": 5 } }',
          ),
        dates: z
          .record(z.string(), dateTest)
          .optional()
          .describe(
            'Date field -> a date (on that day), or a mapping of before, after, on, on_or_before, on_or_after. Fields: created, updated, period.starts, period.ends, and date attributes. Example: { "needed_by": { "on_or_before": "today+2" } }',
          ),
        match: z.enum(ACTION_MATCHES).optional().describe('all (default): every source issue. any: one is enough'),
      })
      .describe('The trigger. Name a status, a flag, attributes, dates, or several of them'),
    run_in: z
      .enum(ACTION_FOLDERS)
      .optional()
      .describe(
        'The folder of the command. project (default): the project folder of the board. workspace: the git ' +
          'worktree of the caller. workspace needs the mode manual, and a run_actions call that names the issue',
      ),
    run: z.string().optional().describe('A shell command, run in the folder that run_in names. A person must approve it'),
    prompt: z.string().optional().describe('Instructions for whoever runs the action'),
    timeout: z.number().int().positive().optional().describe('Seconds the command may run (default 300)'),
  };

  server.registerTool(
    'list_actions',
    {
      title: 'List the actions on the board',
      description:
        'Every action that an issue holds, with its trigger, its state and whether it is due. ' +
        'State: waiting (the trigger does not hold), due (the next run fires it), approval (the ' +
        'command waits for a person to approve it), running, done or failed. Pass `issue` for ' +
        'one issue, with its run log.',
      inputSchema: {
        issue: z.string().optional(),
        due_only: z.boolean().optional().describe('Only the actions that the next run fires'),
      },
      annotations: { readOnlyHint: true },
    },
    guard((args) => {
      const board = context.board();
      if (args.issue) {
        const issue = requireHolder(board, args.issue);
        const entry = readIssueActions(board, issue);
        return json(entry ? toIssueActions(entry) : emptyIssueActions(issue.id));
      }
      const all = toBoardActions(board, boardActions(board));
      const actions = args.due_only
        ? all.actions.filter((action) => action.state === 'due' && action.problems.length === 0)
        : all.actions;
      return json({ actions });
    }),
  );

  if (context.readOnly) return;

  server.registerTool(
    'save_action',
    {
      title: 'Add or change an action',
      description:
        'Give an issue or a registry template an action: a command, a prompt or both, fired ' +
        'once when the trigger holds. A template never fires its actions: instantiate_template ' +
        'copies them onto the issues it creates, and copy_documents copies them with each copy. ' +
        'Example: on LP-12, when every upstream issue is done, prompt "Update the changelog". ' +
        'The trigger reads the current board, so an action whose trigger already holds fires ' +
        'on the next run. A command that you add waits for a person to approve it. With ' +
        '`replace: true` the tool changes an existing action and keeps its run state.',
      inputSchema: {
        issue: z.string().describe('An issue id, or a template id'),
        replace: z.boolean().optional(),
        ...actionInput,
      },
    },
    guard((args) => {
      context.assertWritable();
      const { issue, replace, ...input } = args;
      const result = saveAction(context.board(), issue, input, { as: replace ? 'update' : 'create', approve: false });
      return json({
        issue: result.issue.id,
        action: result.action.id,
        mode: result.action.mode,
        approved: result.approved,
        note: result.approved
          ? undefined
          : `The command waits for approval. Ask a person to run "lpm actions approve ${result.issue.id} ${result.action.id}".`,
      });
    }),
  );

  server.registerTool(
    'remove_action',
    {
      title: 'Remove an action',
      description: 'Delete one action of an issue. The run log keeps its entries.',
      inputSchema: { issue: z.string(), action: z.string() },
    },
    guard((args) => {
      context.assertWritable();
      removeAction(context.board(), args.issue, args.action);
      return json({ issue: args.issue, removed: args.action });
    }),
  );

  server.registerTool(
    'run_actions',
    {
      title: 'Fire the due actions',
      description:
        'Fire each action whose trigger holds and that has not fired, and return what each ' +
        'one did. A run with a prompt returns the prompt: read it and do what it asks. Pass ' +
        '`issue` and `action` to fire one action, and `force: true` to fire it whether or not ' +
        'its trigger holds. `dry_run: true` reports what is due and fires nothing. The outcome ' +
        '`needs_issue` means that the command runs in the workspace and that this call named no ' +
        'issue, so nothing ran. Name the issue only if you work on it. `folder` is the folder ' +
        'where the command ran. This server uses one folder for its full life: if `folder` is not ' +
        'your worktree, run `lpm actions run <issue> <action>` in your worktree instead.',
      inputSchema: {
        issue: z.string().optional(),
        action: z.string().optional(),
        mode: z.enum(ACTION_MODES).optional().describe('Fire only the actions of this mode'),
        force: z.boolean().optional(),
        dry_run: z.boolean().optional(),
      },
    },
    guard(async (args) => {
      context.assertWritable();
      const board = context.board();
      const runs = await runActions(board, {
        issue: args.issue,
        action: args.action,
        mode: args.mode,
        force: args.force,
        dryRun: args.dry_run,
        by: context.authorName(board),
      });
      return json({ runs });
    }),
  );

  server.registerTool(
    'reset_action',
    {
      title: 'Let an action fire again',
      description:
        'Remove the run state of one action, or of every action of the issue, so the next ' +
        'run can fire it again. The run log records the reset.',
      inputSchema: { issue: z.string(), action: z.string().optional() },
    },
    guard((args) => {
      context.assertWritable();
      const board = context.board();
      return json({ issue: args.issue, reset: resetAction(board, args.issue, args.action, context.authorName(board)) });
    }),
  );
}
