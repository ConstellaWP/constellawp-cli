import type { Command } from 'commander';
import type { Backup } from '../../api/types.js';
import { validateProfileName } from '../config.js';
import type { Context } from '../context.js';
import { address, bytes, dateTime, relativeTime } from '../format.js';
import { clean, type Column } from '../output.js';
import { findSite } from '../site-resolver.js';
import { openSession, type ReadOptions } from './shared.js';

export function registerBackups(program: Command, context: Context): void {
  const backups = program.command('backups').description('List the backups of a site');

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
}

async function list(context: Context, profile: string, query: string, json: boolean): Promise<void> {
  const session = openSession(context, profile);
  const sites = await session.call((client) => client.listSites());
  const site = findSite(sites, query, context.bin);
  const backups = await session.call((client) => client.listBackups(site.id));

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
  { header: 'Scope', value: (backup) => SCOPES[backup.scope] ?? backup.scope },
  { header: 'Size', value: (backup) => bytes(backup.size_bytes) },
  { header: 'Origin', value: (backup) => ORIGINS[backup.origin] ?? backup.origin },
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
