import { existsSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Command } from 'commander';
import { ApiError } from '../../api/client.js';
import type { Backup, DownloadUrl, Site } from '../../api/types.js';
import { validateProfileName } from '../config.js';
import type { Context } from '../context.js';
import { downloadArchive, DownloadError, fileNameFromLink, partPath } from '../download.js';
import { CliError, ExitCode, UsageError } from '../errors.js';
import { address, bytes, dateTime, durationWords, relativeTime } from '../format.js';
import { clean, type Column } from '../output.js';
import { describeJob } from '../watch.js';
import { idempotencyKey, openSession, type ReadOptions, type Session } from './shared.js';
import { parseTimeout, waitAndReport, type WaitOptions } from './waiting.js';

interface CreateOptions extends ReadOptions, WaitOptions {
  description?: string;
}

interface DownloadOptions extends ReadOptions {
  latest?: boolean;
  output?: string;
  force?: boolean;
}

export function registerBackups(program: Command, context: Context): void {
  const backups = program.command('backups').description('List, take and download the backups of a site');
  const { bin } = context;

  backups
    .command('list')
    .alias('ls')
    .description('List the backups of a site, newest first')
    .argument('<site>', 'the site: its ID, its domain or an unambiguous part of its name')
    .option('--json', 'print the backups as JSON, as the API returns them')
    .addHelpText(
      'after',
      `
Examples:
  ${context.bin} backups list shop.example.com
  ${context.bin} backups list "Example Shop" --json`,
    )
    .action(async (site: string, _options: ReadOptions, command: Command) => {
      const options = command.optsWithGlobals<ReadOptions>();
      await list(context, validateProfileName(options.profile), site, options.json === true);
    });

  backups
    .command('create')
    .description('Take a full backup of a site')
    .argument('<site>', 'the site: its ID, its domain or an unambiguous part of its name')
    .option('--description <text>', 'a note kept with the backup, 255 characters at most')
    .option('--wait', 'follow the backup until it ends')
    .option('--timeout <duration>', 'with --wait: stop following after this long (90s, 30m, 2h)')
    .option('--json', 'print the job as JSON')
    .addHelpText(
      'after',
      `
Exit codes with --wait: 0 backed up, 3 failed, 124 still running at --timeout.
That makes it a step a deployment script can stop on:

  ${bin} backups create shop.example.com --description "Before release 4.2" --wait`,
    )
    .action(async (site: string, _options: CreateOptions, command: Command) => {
      const options = command.optsWithGlobals<CreateOptions>();
      await create(context, validateProfileName(options.profile), site, options);
    });

  backups
    .command('download')
    .description('Download the archive of a backup, resuming where an earlier download stopped')
    .argument('<site>', 'the site: its ID, its domain or an unambiguous part of its name')
    .argument('[backup]', 'the backup ID, from "backups list"')
    .option('--latest', 'the newest full backup of the site')
    .option('-o, --output <path>', 'where to save it: a file, or an existing directory (default: the archive\'s name, here)')
    .option('--force', 'replace a file that is already there')
    .option('--json', 'print the saved file\'s path and size as JSON')
    .addHelpText(
      'after',
      `
The archive comes straight from your backup storage, through a link valid two
hours. Bytes go to <file>.part first: run the same command again to resume a
download that stopped. The path of the saved file is printed on stdout.

Examples:
  ${bin} backups download shop.example.com --latest
  ${bin} backups download shop.example.com 01a258ab-451e-714a-8c26-30e9896463c6 -o ~/Backups/`,
    )
    .action(async (site: string, backup: string | undefined, _options: DownloadOptions, command: Command) => {
      const options = command.optsWithGlobals<DownloadOptions>();
      await download(context, validateProfileName(options.profile), site, backup, options);
    });
}

async function create(context: Context, profile: string, query: string, options: CreateOptions): Promise<void> {
  const timeoutSeconds = parseTimeout(options);
  const description = options.description?.trim();

  if (description !== undefined && description.length > 255) {
    throw new UsageError(`--description takes 255 characters at most; this one has ${description.length}.`);
  }

  const session = openSession(context, profile);
  const site = await session.site(query);
  const label = `${clean(site.name)} (${clean(address(site.url))})`;
  const accepted = await session.call(
    (client) =>
      client.createBackup(site.id, description ? { description } : {}, { idempotencyKey: idempotencyKey() }),
    { notFound: `The site ${label} is no longer there.`, ability: 'backups:create' },
  );
  const { job } = accepted;

  context.output.success(`Backup of ${label} queued (job ${job.id}).`);

  if (options.wait !== true) {
    if (options.json === true) {
      context.output.json(accepted);
    }

    context.output.info(context.output.paintErr.dim(`Follow it with: ${context.bin} jobs watch ${job.id}`));
    return;
  }

  await waitAndReport(context, session, job, {
    timeoutSeconds,
    label: describeJob(job),
    json: options.json === true,
    print: (ended) => ({ job: ended }),
  });
}

async function download(
  context: Context,
  profile: string,
  query: string,
  backupId: string | undefined,
  options: DownloadOptions,
): Promise<void> {
  if (backupId !== undefined && options.latest === true) {
    throw new UsageError('Name a backup, or use --latest: not both.');
  }

  if (backupId === undefined && options.latest !== true) {
    throw new UsageError('Name the backup to download, or use --latest.', `List the backups with: ${context.bin} backups list <site>`);
  }

  const session = openSession(context, profile);
  const site = await session.site(query);
  const backup = await pickBackup(context, session, site, backupId);
  const about = {
    notFound: `No backup ${clean(backup.id)} of ${clean(site.name)}.`,
    notFoundHint: `List the backups with: ${context.bin} backups list ${clean(address(site.url))}`,
    ability: 'backups:download',
  };

  let first: DownloadUrl | undefined = await session.call((client) => client.createDownloadUrl(site.id, backup.id), about);
  const target = targetPath(options.output, fileNameFromLink(first.url) ?? defaultName(site, backup));

  if (existsSync(target) && options.force !== true) {
    throw new UsageError(`${target} is already there.`, 'Replace it with --force, or save elsewhere with -o.');
  }

  const resuming = existsSync(partPath(target));
  const progress = new DownloadProgress(context, target);
  const controller = new AbortController();
  const unsubscribe = context.io.onInterrupt?.(() => controller.abort());
  const started = Date.now();

  if (resuming) {
    context.output.info(`Resuming the download into ${target}.part`);
  }

  try {
    const result = await downloadArchive({
      backupId: backup.id,
      path: target,
      link: async () => {
        const link = first ?? (await session.call((client) => client.createDownloadUrl(site.id, backup.id), about));
        first = undefined;
        return link;
      },
      onProgress: (received, total) => progress.update(received, total),
      onRetry: (message) => progress.note(message),
      signal: controller.signal,
    });

    progress.stop();

    const seconds = (Date.now() - started) / 1000;
    const fetched = result.bytes - result.resumedFrom;
    const speed = seconds > 0 && fetched > 0 ? `, ${bytes(fetched / seconds)}/s` : '';

    context.output.success(
      `Saved ${bytes(result.bytes)} in ${durationWords(seconds)}${speed}${result.resumedFrom > 0 ? `, resumed at ${bytes(result.resumedFrom)}` : ''}.`,
    );

    if (options.json === true) {
      context.output.json({ path: resolve(result.path), size_bytes: result.bytes, backup_id: backup.id, site_id: site.id });
    } else {
      context.output.data(result.path);
    }
  } catch (error) {
    progress.stop();

    if (error instanceof DownloadError) {
      const kept = error.kept > 0 ? ` ${bytes(error.kept)} are kept in ${target}.part.` : '';

      throw new CliError(
        `${error.message}${kept}`,
        controller.signal.aborted ? ExitCode.Interrupted : ExitCode.Error,
        error.kept > 0 ? 'Run the same command again to resume.' : undefined,
      );
    }

    throw error;
  } finally {
    unsubscribe?.();
  }
}

/** The backup named, or the newest full one. */
async function pickBackup(context: Context, session: Session, site: Site, backupId: string | undefined): Promise<Backup> {
  const backups = await session.call((client) => client.listBackups(site.id), { ability: 'backups:read' });

  if (backupId === undefined) {
    const latest = backups.find((candidate) => candidate.scope === 'full');

    if (latest === undefined) {
      throw new CliError(`${clean(site.name)} has no full backup to download.`, ExitCode.NotFound, `Take one with: ${context.bin} backups create ${clean(address(site.url))} --wait`);
    }

    return latest;
  }

  const wanted = backupId.trim().toLowerCase();
  const backup = backups.find((candidate) => candidate.id.toLowerCase() === wanted);

  if (backup === undefined) {
    throw new CliError(
      `No backup ${clean(backupId)} of ${clean(site.name)}.`,
      ExitCode.NotFound,
      `List the backups with: ${context.bin} backups list ${clean(address(site.url))}`,
    );
  }

  return backup;
}

/** `-o` as given, a directory joined with the archive's name, or the name alone. */
function targetPath(output: string | undefined, name: string): string {
  if (output === undefined || output === '') {
    return name;
  }

  if (output.endsWith('/') || output.endsWith('\\') || (existsSync(output) && statSync(output).isDirectory())) {
    return join(output, name);
  }

  return output;
}

function defaultName(site: Site, backup: Backup): string {
  const host = address(site.url).replace(/[^a-z0-9.-]+/gi, '-');
  const date = dateTime(backup.created_at).replace(/[: ]/g, '-');
  return `${host}-${date}-${backup.id.slice(0, 8)}.zip`;
}

/** A progress line on a terminal, redrawn at most five times a second; nothing elsewhere. */
class DownloadProgress {
  readonly #context: Context;
  readonly #name: string;
  readonly #live: boolean;
  readonly #started = Date.now();
  #drawn = 0;
  #shown = false;

  constructor(context: Context, path: string) {
    this.#context = context;
    this.#name = path;
    this.#live = context.io.stderr.isTTY === true;
  }

  update(received: number, total: number | null): void {
    const now = Date.now();

    if (!this.#live || now - this.#drawn < 200) {
      return;
    }

    this.#drawn = now;
    this.#shown = true;

    const percent = total ? ` ${Math.floor((received / total) * 100)}%` : '';
    const of = total ? ` of ${bytes(total)}` : '';
    const seconds = (now - this.#started) / 1000;
    const speed = seconds > 1 ? `, ${bytes(received / seconds)}/s` : '';

    this.#context.io.stderr.write(`\r\u001b[2KDownloading ${this.#name}${percent} (${bytes(received)}${of}${speed})`);
  }

  note(text: string): void {
    this.stop();
    this.#context.output.info(this.#context.output.paintErr.dim(text));
  }

  stop(): void {
    if (this.#shown) {
      this.#context.io.stderr.write('\r\u001b[2K');
      this.#shown = false;
    }
  }
}

async function list(context: Context, profile: string, query: string, json: boolean): Promise<void> {
  const session = openSession(context, profile);
  const site = await session.site(query);
  const backups = await session.call((client) => client.listBackups(site.id), { ability: 'backups:read' });

  if (json) {
    context.output.json(backups);
    return;
  }

  const label = `${clean(site.name)} (${clean(address(site.url))})`;

  if (backups.length === 0) {
    context.output.info(`No backups of ${label} yet.`);
    return;
  }

  if (context.io.stdout.isTTY === true) {
    context.output.info(context.output.paintErr.dim(`Backups of ${label}`));
  }

  context.output.table(BACKUP_COLUMNS, backups);
}

const SCOPES: Record<string, string> = {
  full: 'full',
  'database-only': 'database only',
  differential: 'differential',
};

const ORIGINS: Record<string, string> = {
  manual: 'manual',
  policy: 'scheduled',
  pre_update: 'before update',
};

const BACKUP_COLUMNS: Column<Backup>[] = [
  { header: 'Created', value: (backup) => dateTime(backup.created_at) },
  { header: 'Scope', value: (backup) => (backup.scope === null ? '—' : (SCOPES[backup.scope] ?? backup.scope)) },
  { header: 'Size', value: (backup) => bytes(backup.size_bytes) },
  { header: 'Origin', value: (backup) => (backup.origin === null ? '—' : (ORIGINS[backup.origin] ?? backup.origin)) },
  { header: 'Storage', value: storage },
  {
    header: 'Expires',
    value: (backup) => (backup.expires_at === null ? 'never' : relativeTime(backup.expires_at)),
  },
  { header: 'ID', value: (backup) => backup.id, color: (_backup, paint) => paint.dim },
];

function storage(backup: Backup): string {
  const names = (backup.destinations.length > 0 ? backup.destinations : backup.destination ? [backup.destination] : []).map(
    (destination) => destination.name,
  );

  if (names.length === 0) {
    return '—';
  }

  return names.length === 1 ? (names[0] as string) : `${names[0]} +${names.length - 1}`;
}
