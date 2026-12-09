import type { Command } from 'commander';
import { ApiError } from '../../api/client.js';
import type { ExtensionRow, FleetUpdateRow, PendingItem, Site, SiteUpdates, UpdateRequest, UpdatesAccepted } from '../../api/types.js';
import { validateProfileName } from '../config.js';
import type { Context } from '../context.js';
import { CliError, ExitCode, UsageError } from '../errors.js';
import { address, orEmpty, plural, relativeTime } from '../format.js';
import { clean, type Column } from '../output.js';
import { askYesNo } from '../prompt.js';
import { followJob, reportFinished } from '../watch.js';
import { idempotencyKey, openSession, type ReadOptions, type Session } from './shared.js';
import { parseTimeout, waitAndReport, type WaitOptions } from './waiting.js';

/** Under this age, a full backup is recent enough that "no backup" comes first. */
const RECENT_BACKUP_SECONDS = 3600;

interface ListOptions extends ReadOptions {
  plugin?: string;
  theme?: string;
}

interface RunOptions extends ReadOptions, WaitOptions {
  all?: boolean;
  plugin?: string[];
  theme?: string[];
  core?: boolean;
  translations?: boolean;
  /** true with --backup, false with --no-backup, undefined with neither. */
  backup?: boolean;
}

export function registerUpdates(program: Command, context: Context): void {
  const updates = program.command('updates').description('See and run the updates of WordPress, plugins and themes');
  const { bin } = context;

  updates
    .command('list')
    .alias('ls')
    .description('List what waits to be updated: on one site, across the fleet, or where a plugin or theme is installed')
    .argument('[site]', 'a site: its ID, its domain or an unambiguous part of its name')
    .option('--plugin <slug>', 'every site where this plugin is installed, and whether it is up to date')
    .option('--theme <slug>', 'every site where this theme is installed, and whether it is up to date')
    .option('--json', 'print the result as JSON, as the API returns it')
    .addHelpText(
      'after',
      `
Without <site>, lists the sites with updates waiting.

Examples:
  ${bin} updates list
  ${bin} updates list shop.example.com
  ${bin} updates list --plugin woocommerce`,
    )
    .action(async (site: string | undefined, _options: ListOptions, command: Command) => {
      const options = command.optsWithGlobals<ListOptions>();
      await list(context, validateProfileName(options.profile), site, options);
    });

  updates
    .command('run')
    .description('Update WordPress, plugins, themes or translations on a site')
    .argument('<site>', 'the site: its ID, its domain or an unambiguous part of its name')
    .option('--all', 'everything that has an update pending')
    .option('--plugin <slug...>', 'these plugins (repeat it, or separate slugs with commas)')
    .option('--theme <slug...>', 'these themes')
    .option('--core', 'WordPress itself')
    .option('--translations', 'the translations')
    .option('--backup', 'take a full backup first, then update')
    .option('--no-backup', 'update without taking a backup first')
    .option('--wait', 'follow the update (and the backup first) until it ends')
    .option('--timeout <duration>', 'with --wait: stop following after this long (90s, 30m, 2h)')
    .option('--json', 'print the jobs as JSON')
    .addHelpText(
      'after',
      `
The API needs to know whether to back the site up first, and the CLI never
decides it for you. In a terminal it asks, citing the last full backup: yes by
default, no by default when the last full backup is less than an hour old.
In a script, say it with --backup or --no-backup.

Exit codes with --wait: 0 updated, 4 finished with errors, 3 failed.

Examples:
  ${bin} updates run shop.example.com --all
  ${bin} updates run shop.example.com --plugin woocommerce akismet --no-backup --wait
  ${bin} updates run shop.example.com --core --translations --backup --wait --timeout 30m`,
    )
    .action(async (site: string, _options: RunOptions, command: Command) => {
      const options = command.optsWithGlobals<RunOptions>();
      await run(context, validateProfileName(options.profile), site, options);
    });
}

async function list(context: Context, profile: string, query: string | undefined, options: ListOptions): Promise<void> {
  const json = options.json === true;

  if (options.plugin !== undefined && options.theme !== undefined) {
    throw new UsageError('Give --plugin or --theme, not both.');
  }

  const extension: { plugin: string } | { theme: string } | undefined =
    options.plugin !== undefined ? { plugin: options.plugin } : options.theme !== undefined ? { theme: options.theme } : undefined;

  if (extension !== undefined && query !== undefined) {
    throw new UsageError(
      '--plugin and --theme look across the fleet: leave out <site>.',
      `To see what waits on ${clean(query)}: ${context.bin} updates list ${clean(query)}`,
    );
  }

  const session = openSession(context, profile);
  const about = { ability: 'updates:read' };

  if (extension !== undefined) {
    const rows = await session.call((client) => client.extensionUpdates(extension), about);
    const kind = 'plugin' in extension ? 'plugin' : 'theme';
    const slug = 'plugin' in extension ? extension.plugin : extension.theme;

    if (json) {
      context.output.json(rows);
    } else if (rows.length === 0) {
      context.output.info(`No site has the ${kind} "${clean(slug)}".`);
    } else {
      context.output.table(EXTENSION_COLUMNS, rows);
    }

    return;
  }

  if (query === undefined) {
    const rows = await session.call((client) => client.fleetUpdates(), about);

    if (json) {
      context.output.json(rows);
    } else if (rows.length === 0) {
      context.output.info('Every site is up to date.');
    } else {
      context.output.table(FLEET_COLUMNS, rows);
    }

    return;
  }

  const site = await session.site(query);
  const updates = await session.call((client) => client.siteUpdates(site.id), about);

  if (json) {
    context.output.json(updates);
    return;
  }

  printSiteUpdates(context, site, updates);
}

function printSiteUpdates(context: Context, site: Site, updates: SiteUpdates): void {
  const { output } = context;
  const label = `${clean(site.name)} (${clean(address(site.url))})`;
  const facts = [
    `inventory ${updates.last_inventory_at ? relativeTime(updates.last_inventory_at) : 'never read'}`,
    `last full backup ${updates.last_full_backup_at ? relativeTime(updates.last_full_backup_at) : 'never'}`,
  ];

  output.info(output.paintErr.dim(`${label}: ${facts.join(', ')}.`));

  if (updates.updates_unavailable !== null) {
    output.warn(`Updates cannot start on this site: ${clean(updates.updates_unavailable)}`);
  }

  const rows = pendingRows(updates);

  if (rows.length === 0 && updates.translations === 0) {
    output.info(`Nothing to update on ${label}.`);
    return;
  }

  if (rows.length > 0) {
    output.table(PENDING_COLUMNS, rows);
  }

  if (updates.translations > 0) {
    output.data(`${rows.length > 0 ? '\n' : ''}${plural(updates.translations, 'translation update')} pending.`);
  }
}

interface PendingRow {
  type: 'core' | 'plugin' | 'theme';
  slug: string;
  name: string;
  installed: string | null;
  available: string | null;
  note: string;
}

function pendingRows(updates: SiteUpdates): PendingRow[] {
  const rows: PendingRow[] = [];

  if (updates.core !== null) {
    rows.push({
      type: 'core',
      slug: 'wordpress',
      name: 'WordPress',
      installed: updates.core.installed,
      available: updates.core.available,
      note: updates.core.managed_by_host ? 'updated by the host' : '',
    });
  }

  const item = (type: 'plugin' | 'theme') => (pending: PendingItem): PendingRow => ({
    type,
    slug: pending.slug,
    name: pending.name ?? pending.slug,
    installed: pending.installed,
    available: pending.available,
    note: [
      pending.blocked_by ?? '',
      pending.blocked_after_core_update ? `after the WordPress update: ${pending.blocked_after_core_update}` : '',
      pending.package_available ? '' : 'no package to install',
      pending.active ? '' : 'inactive',
    ]
      .filter(Boolean)
      .join('; '),
  });

  rows.push(...updates.plugins.map(item('plugin')), ...updates.themes.map(item('theme')));

  return rows;
}

const PENDING_COLUMNS: Column<PendingRow>[] = [
  { header: 'Type', value: (row) => row.type },
  { header: 'Name', value: (row) => row.name },
  { header: 'Slug', value: (row) => row.slug, color: (_row, paint) => paint.dim },
  { header: 'Installed', value: (row) => orEmpty(row.installed) },
  { header: 'Available', value: (row) => orEmpty(row.available), color: (_row, paint) => paint.green },
  { header: 'Note', value: (row) => row.note, color: (row, paint) => (row.note === '' ? undefined : paint.yellow) },
];

const FLEET_COLUMNS: Column<FleetUpdateRow>[] = [
  { header: 'Site', value: (row) => row.site.name },
  { header: 'Address', value: (row) => address(row.site.url) },
  { header: 'Pending', value: (row) => String(row.pending_updates) },
  { header: 'Busy', value: (row) => (row.busy ? 'yes' : ''), color: (row, paint) => (row.busy ? paint.yellow : undefined) },
];

const EXTENSION_COLUMNS: Column<ExtensionRow>[] = [
  { header: 'Site', value: (row) => row.site.name },
  { header: 'Address', value: (row) => address(row.site.url) },
  { header: 'Installed', value: (row) => orEmpty(row.installed) },
  {
    header: 'Available',
    value: (row) => (row.has_update ? orEmpty(row.available) : 'up to date'),
    color: (row, paint) => (row.has_update ? paint.green : paint.dim),
  },
  { header: 'Active', value: (row) => (row.active ? 'yes' : 'no') },
];

/** `--plugin a,b --plugin c` → `['a', 'b', 'c']`, without blanks or repeats. */
export function slugs(values: string[] | undefined): string[] {
  const all = (values ?? []).flatMap((value) => value.split(',')).map((value) => value.trim()).filter(Boolean);
  return [...new Set(all)];
}

/** The body of `POST /sites/{site}/updates`, without `backup_first`. */
export function selection(options: RunOptions, bin = 'constellawp'): Omit<UpdateRequest, 'backup_first'> {
  const plugins = slugs(options.plugin);
  const themes = slugs(options.theme);
  const named = plugins.length > 0 || themes.length > 0 || options.core === true || options.translations === true;

  if (options.all === true && named) {
    throw new UsageError('Give --all, or name what to update with --plugin, --theme, --core or --translations: not both.');
  }

  if (options.all === true) {
    return { all: true };
  }

  if (!named) {
    throw new UsageError(
      'Say what to update: --all, or --plugin, --theme, --core, --translations.',
      `See what waits first: ${bin} updates list <site>`,
    );
  }

  return {
    ...(options.core === true ? { core: true } : {}),
    ...(options.translations === true ? { translations: true } : {}),
    ...(plugins.length > 0 ? { plugins: plugins.map((slug) => ({ slug })) } : {}),
    ...(themes.length > 0 ? { themes: themes.map((slug) => ({ slug })) } : {}),
  };
}

/** Whether a question can be asked: both ends of it are a terminal. */
export function canAsk(context: Context): boolean {
  return context.io.stdin.isTTY === true && context.io.stderr.isTTY === true;
}

async function run(context: Context, profile: string, query: string, options: RunOptions): Promise<void> {
  const wanted = selection(options, context.bin);
  const timeoutSeconds = parseTimeout(options);

  // The choice is checked before anything is sent: a script learns at once.
  if (options.backup === undefined && !canAsk(context)) {
    throw new UsageError(
      'Say whether to back the site up first: add --backup or --no-backup.',
      'updates run cannot ask here, as this is not a terminal. ConstellaWP needs the choice,\nand the CLI never makes it for you.',
    );
  }

  const session = openSession(context, profile);
  const site = await session.site(query);
  const label = `${clean(site.name)} (${clean(address(site.url))})`;
  let backupFirst = options.backup;

  if (backupFirst === undefined) {
    backupFirst = await askForBackup(context, session, site, wanted);
  }

  const request: UpdateRequest = { ...wanted, backup_first: backupFirst };
  let accepted: UpdatesAccepted;

  try {
    accepted = await session.client.runUpdates(site.id, request, { idempotencyKey: idempotencyKey() });
  } catch (error) {
    if (error instanceof ApiError && error.code === 'nothing_to_update') {
      // Up to date is where an update leads: not an error for a script.
      context.output.info(`Nothing to update on ${label}: ${clean(error.message)}`);

      if (options.json === true) {
        context.output.json({ job: null, backup_job: null });
      }

      return;
    }

    if (error instanceof ApiError && error.code === 'no_backup_destination' && backupFirst) {
      throw new CliError(
        `${clean(error.message)} (HTTP ${error.status}, ${error.code})`,
        ExitCode.Refused,
        `Add a backup storage in ConstellaWP, or update without a backup: --no-backup`,
      );
    }

    throw error instanceof ApiError
      ? context.describeApiError(error, session.credentials, session.client.origin, {
          notFound: `The site ${label} is no longer there.`,
          ability: 'updates:run',
        })
      : error;
  }

  const { job, backup_job: backupJob } = accepted;

  context.output.success(
    backupJob !== null
      ? `Update queued on ${label}, after a full backup (job ${job.id}; backup job ${backupJob.id}).`
      : `Update queued on ${label}, without a backup first (job ${job.id}).`,
  );

  if (options.wait !== true) {
    if (options.json === true) {
      context.output.json(accepted);
    }

    context.output.info(context.output.paintErr.dim(`Follow it with: ${context.bin} jobs watch ${job.id}`));
    return;
  }

  const started = Date.now();
  let backupEnded = backupJob;

  if (backupJob !== null) {
    const backupLabel = `Backup of ${clean(site.name)} before the update`;
    backupEnded = await followJob(context, session, backupJob, { timeoutSeconds, label: backupLabel });
    reportFinished(context, backupEnded, backupLabel);
  }

  const remaining = timeoutSeconds === undefined ? undefined : Math.max(timeoutSeconds - (Date.now() - started) / 1000, 1);

  await waitAndReport(context, session, job, {
    timeoutSeconds: remaining,
    label: `Update of ${clean(site.name)}`,
    json: options.json === true,
    print: (ended) => ({ job: ended, backup_job: backupEnded }),
  });
}

/**
 * A backup before updates is never decided in silence: the person is asked.
 * Yes by default; no by default when the last full backup is less than an
 * hour old.
 */
async function askForBackup(
  context: Context,
  session: Session,
  site: Site,
  wanted: Omit<UpdateRequest, 'backup_first'>,
): Promise<boolean> {
  const { output } = context;
  let updates: SiteUpdates | undefined;

  try {
    updates = await session.client.siteUpdates(site.id);
  } catch (error) {
    // Without updates:read, the site's own record still says when it was backed up.
    if (!(error instanceof ApiError && error.status === 403)) {
      throw error instanceof ApiError ? context.describeApiError(error, session.credentials, session.client.origin) : error;
    }
  }

  if (updates !== undefined) {
    output.info(`${clean(site.name)} (${clean(address(site.url))}): ${describeSelection(wanted, updates)}.`);
  }

  const lastFull = updates?.last_full_backup_at ?? site.last_full_backup_at;
  const input = context.io.stdin as unknown as NodeJS.ReadableStream;
  const prompt = context.io.stderr as unknown as NodeJS.WritableStream;
  const ask = backupQuestion(lastFull, updates?.backup_possible ?? true);

  if (ask.warning !== undefined) {
    output.warn(ask.warning);
  }

  const answer = await askYesNo(ask.question, ask.defaultYes, input, prompt);

  if (ask.answerMeansBackup) {
    return answer;
  }

  if (!answer) {
    throw new CliError('Cancelled: nothing was started.', ExitCode.Error, 'Add a backup storage in ConstellaWP, under Storage.');
  }

  return false;
}

export interface BackupQuestion {
  question: string;
  defaultYes: boolean;
  /** true: "yes" means back up first. false: "yes" means update without a backup, as none can be taken. */
  answerMeansBackup: boolean;
  warning?: string;
}

/**
 * What to ask before an update. A full backup less than an hour old makes
 * "no" the default; otherwise "yes". Without storage, the only question left
 * is whether to go on without a backup, "no" by default.
 */
export function backupQuestion(lastFullBackupAt: string | null, backupPossible: boolean, now: Date = new Date()): BackupQuestion {
  if (!backupPossible) {
    return {
      question: 'Update without a backup?',
      defaultYes: false,
      answerMeansBackup: false,
      warning: 'No backup can be taken first: this organization has no backup storage.',
    };
  }

  if (lastFullBackupAt === null) {
    return { question: 'No full backup of this site yet. Take one first?', defaultYes: true, answerMeansBackup: true };
  }

  const age = (now.getTime() - Date.parse(lastFullBackupAt)) / 1000;
  const recent = Number.isFinite(age) && age < RECENT_BACKUP_SECONDS;

  return {
    question: `Last full backup: ${relativeTime(lastFullBackupAt, now)}. Take a backup first?`,
    defaultYes: !recent,
    answerMeansBackup: true,
  };
}

/** "3 plugins and WordPress pending", "the plugins nordic-forms, aurora-gallery". */
function describeSelection(wanted: Omit<UpdateRequest, 'backup_first'>, updates: SiteUpdates): string {
  if (wanted.all === true) {
    const parts = [
      updates.core !== null ? 'WordPress' : '',
      updates.plugins.length > 0 ? plural(updates.plugins.length, 'plugin') : '',
      updates.themes.length > 0 ? plural(updates.themes.length, 'theme') : '',
      updates.translations > 0 ? plural(updates.translations, 'translation') : '',
    ].filter(Boolean);

    return parts.length > 0 ? `updating everything pending (${parts.join(', ')})` : 'nothing seems pending';
  }

  const parts = [
    wanted.core ? 'WordPress' : '',
    wanted.plugins?.length ? `the plugin${wanted.plugins.length > 1 ? 's' : ''} ${wanted.plugins.map((p) => clean(p.slug)).join(', ')}` : '',
    wanted.themes?.length ? `the theme${wanted.themes.length > 1 ? 's' : ''} ${wanted.themes.map((t) => clean(t.slug)).join(', ')}` : '',
    wanted.translations ? 'the translations' : '',
  ].filter(Boolean);

  return `updating ${parts.join(', ')}`;
}
