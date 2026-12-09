import { Option, type Command } from 'commander';
import { ApiError } from '../../api/client.js';
import type { Job } from '../../api/types.js';
import { validateProfileName } from '../config.js';
import type { Context } from '../context.js';
import { UsageError } from '../errors.js';
import { dateTime, orEmpty, relativeTime } from '../format.js';
import { clean, type Column, type Painter } from '../output.js';
import { describeJob, isFinished, itemCounts, progressText } from '../watch.js';
import { idempotencyKey, openSession, type GlobalOptions, type ReadOptions, type Session } from './shared.js';
import { parseTimeout, waitAndReport, type WaitOptions } from './waiting.js';

export const JOB_STATUSES = ['queued', 'running', 'success', 'warning', 'failed'] as const;
export const JOB_TYPES = [
  'backup',
  'restore',
  'server_restore',
  'update_all',
  'update_core',
  'update_plugins',
  'update_themes',
  'inventory',
] as const;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface ListOptions extends ReadOptions {
  site?: string;
  status?: (typeof JOB_STATUSES)[number];
  type?: (typeof JOB_TYPES)[number];
  limit: string;
}

export function registerJobs(program: Command, context: Context): void {
  const jobs = program.command('jobs').description('Follow the backups, updates and other jobs of your sites');
  const { bin } = context;

  jobs
    .command('list')
    .alias('ls')
    .description('List the latest jobs, newest first')
    .option('--site <site>', 'only the jobs of this site')
    .addOption(new Option('--status <status>', 'only the jobs in this state').choices(JOB_STATUSES))
    .addOption(new Option('--type <type>', 'only the jobs of this kind').choices(JOB_TYPES))
    .option('--limit <count>', 'how many jobs to list, 1 to 1000', '20')
    .option('--json', 'print the jobs as JSON, as the API returns them')
    .addHelpText(
      'after',
      `
Examples:
  ${bin} jobs list
  ${bin} jobs list --site shop.example.com --status failed
  ${bin} jobs list --type backup --limit 100 --json`,
    )
    .action(async (_options: ListOptions, command: Command) => {
      const options = command.optsWithGlobals<ListOptions>();
      await list(context, validateProfileName(options.profile), options);
    });

  jobs
    .command('show')
    .description('Show one job: its state, its progress, why it failed')
    .argument('<job>', 'the job ID')
    .option('--json', 'print the job as JSON, as the API returns it')
    .action(async (id: string, _options: ReadOptions, command: Command) => {
      const options = command.optsWithGlobals<ReadOptions>();
      await show(context, validateProfileName(options.profile), id, options.json === true);
    });

  jobs
    .command('watch')
    .description('Follow a job until it ends')
    .argument('<job>', 'the job ID')
    .option('--timeout <duration>', 'stop following after this long (90s, 30m, 2h)')
    .option('--json', 'print the job as JSON once it ends')
    .addHelpText(
      'after',
      `
Exit codes: 0 succeeded, 4 finished with errors, 3 failed, 124 still running
at --timeout. Ctrl-C stops following; the job goes on.`,
    )
    .action(async (id: string, _options: ReadOptions & WaitOptions, command: Command) => {
      const options = command.optsWithGlobals<ReadOptions & WaitOptions>();
      await watch(context, validateProfileName(options.profile), id, options);
    });

  jobs
    .command('retry')
    .description('Start a failed job again')
    .argument('<job>', 'the ID of the failed job')
    .option('--wait', 'follow the job until it ends')
    .option('--timeout <duration>', 'with --wait: stop following after this long (90s, 30m, 2h)')
    .option('--json', 'print the job as JSON')
    .addHelpText(
      'after',
      `
A restore is never started again from the CLI.

Exit codes with --wait: 0 succeeded, 4 finished with errors, 3 failed.`,
    )
    .action(async (id: string, _options: GlobalOptions & WaitOptions & ReadOptions, command: Command) => {
      const options = command.optsWithGlobals<GlobalOptions & WaitOptions & ReadOptions>();
      await retry(context, validateProfileName(options.profile), id, options);
    });
}

async function list(context: Context, profile: string, options: ListOptions): Promise<void> {
  const limit = Number(options.limit);

  if (!Number.isInteger(limit) || limit < 1 || limit > 1000) {
    throw new UsageError(`--limit takes a whole number from 1 to 1000, not "${options.limit}".`);
  }

  const session = openSession(context, profile);
  const site = options.site === undefined ? undefined : await session.site(options.site);
  const jobs = await session.call(
    (client) => client.listJobs({ site: site?.id, status: options.status, type: options.type }, { limit }),
    { ability: 'jobs:read' },
  );

  if (options.json === true) {
    context.output.json(jobs);
    return;
  }

  if (jobs.length === 0) {
    context.output.info(site === undefined && options.status === undefined && options.type === undefined ? 'No jobs yet.' : 'No job matches.');
    return;
  }

  context.output.table(JOB_COLUMNS, jobs);
}

async function show(context: Context, profile: string, id: string, json: boolean): Promise<void> {
  const session = openSession(context, profile);
  const job = await readJob(context, session, id);

  if (json) {
    context.output.json(job);
    return;
  }

  const { paint } = context.output;
  const rows: [string, string][] = [
    ['Job', job.id],
    ['Site', `${clean(orEmpty(job.site_name))}  ${paint.dim(job.site_id)}`],
    ['Type', `${clean(job.type_label || job.type)}${job.agent_update ? ' (the ConstellaWP agent)' : ''}`],
    ['Status', statusColor(job.status, paint)(isFinished(job) ? clean(job.status) : progressText(job))],
  ];

  const counts = itemCounts(job);

  if (counts !== '') {
    rows.push(['Items', counts]);
  }

  rows.push(['Created', `${dateTime(job.created_at)} (${relativeTime(job.created_at)})`]);

  if (job.started_at !== null) {
    rows.push(['Started', dateTime(job.started_at)]);
  }

  if (job.finished_at !== null) {
    rows.push(['Finished', `${dateTime(job.finished_at)}${job.duration ? `, after ${clean(job.duration)}` : ''}`]);
  }

  if (job.origin !== null) {
    rows.push(['Started by', origin(job)]);
  }

  if (job.error) {
    rows.push(['Error', paint.red(clean(job.error))]);
  }

  rows.push(['Dashboard', clean(job.dashboard_url)]);

  for (const [label, value] of rows) {
    context.output.data(`${paint.dim(label.padEnd(11))}${value}`);
  }

  const reasons = Object.entries(job.reasons ?? {});

  if (reasons.length > 0) {
    context.output.data(paint.dim('Reasons'));

    for (const [item, reason] of reasons) {
      context.output.data(`  ${clean(item)}: ${clean(String(reason))}`);
    }
  }
}

async function watch(context: Context, profile: string, id: string, options: ReadOptions & WaitOptions): Promise<void> {
  const timeoutSeconds = parseTimeout(options, false);
  const session = openSession(context, profile);
  const job = await readJob(context, session, id);

  await waitAndReport(context, session, job, { timeoutSeconds, label: describeJob(job), json: options.json === true });
}

async function retry(context: Context, profile: string, id: string, options: ReadOptions & WaitOptions): Promise<void> {
  const timeoutSeconds = parseTimeout(options);
  checkJobId(id);

  const session = openSession(context, profile);
  const accepted = await session.call((client) => client.retryJob(id, { idempotencyKey: idempotencyKey() }), {
    notFound: `No job ${clean(id)}, or it is out of this token's reach.`,
    notFoundHint: `List the jobs with: ${context.bin} jobs list --status failed`,
    ability: 'backups:create, updates:run or sites:sync, depending on the job',
  });
  const { job } = accepted;
  const label = describeJob(job);

  context.output.success(`${label} started again (job ${job.id}).`);

  if (options.wait !== true) {
    if (options.json === true) {
      context.output.json(accepted);
    }

    context.output.info(context.output.paintErr.dim(`Follow it with: ${context.bin} jobs watch ${job.id}`));
    return;
  }

  await waitAndReport(context, session, job, { timeoutSeconds, label, json: options.json === true, print: (ended) => ({ job: ended }) });
}

/** The job, with "not found" said in terms of the ID given. */
async function readJob(context: Context, session: Session, id: string): Promise<Job> {
  checkJobId(id);

  try {
    return await session.client.getJob(id);
  } catch (error) {
    throw error instanceof ApiError
      ? context.describeApiError(error, session.credentials, session.client.origin, {
          notFound: `No job ${clean(id)}, or it is out of this token's reach.`,
          notFoundHint: `List the jobs with: ${context.bin} jobs list`,
          ability: 'jobs:read',
        })
      : error;
  }
}

function checkJobId(id: string): void {
  if (!UUID.test(id.trim())) {
    throw new UsageError(`"${clean(id)}" is not a job ID.`, `Job IDs look like 01a258ab-4531-73b9-8af5-e80d19f92428: copy one from "jobs list".`);
  }
}

function origin(job: Job): string {
  const via = job.origin?.via ?? '';
  const parts = [
    { dashboard: 'the dashboard', api: 'the API', mcp: 'an AI agent (MCP)', schedule: 'a schedule', system: 'ConstellaWP' }[via] ?? clean(via),
  ];

  if (job.origin?.token_name) {
    parts.push(`token "${clean(job.origin.token_name)}"`);
  }

  if (job.origin?.client) {
    parts.push(clean(job.origin.client));
  }

  return parts.join(', ');
}

function statusColor(status: string, paint: Painter): (text: string) => string {
  switch (status) {
    case 'success':
      return paint.green;
    case 'warning':
      return paint.yellow;
    case 'failed':
      return paint.red;
    case 'running':
      return paint.cyan;
    default:
      return (text) => text;
  }
}

const JOB_COLUMNS: Column<Job>[] = [
  { header: 'Created', value: (job) => relativeTime(job.created_at) },
  { header: 'Site', value: (job) => orEmpty(job.site_name) },
  { header: 'Type', value: (job) => job.type_label || job.type },
  { header: 'Status', value: (job) => job.status, color: (job, paint) => statusColor(job.status, paint) },
  {
    header: 'Result',
    value: (job) => {
      if (!isFinished(job)) {
        return progressText(job).replace(/^[a-z]+(, )?/, '');
      }

      const error = job.status === 'failed' && job.error ? shorten(job.error, 60) : '';

      return [itemCounts(job), error, job.duration ?? ''].filter(Boolean).join(' · ');
    },
  },
  { header: 'ID', value: (job) => job.id, color: (_job, paint) => paint.dim },
];

function shorten(text: string, width: number): string {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length <= width ? line : `${line.slice(0, width - 1)}…`;
}
