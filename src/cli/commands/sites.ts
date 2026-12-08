import type { Command } from 'commander';
import type { Site } from '../../api/types.js';
import { validateProfileName } from '../config.js';
import type { Context } from '../context.js';
import { address, orEmpty, relativeTime } from '../format.js';
import type { Column, Painter } from '../output.js';
import { openSession, type ReadOptions } from './shared.js';

export function registerSites(program: Command, context: Context): void {
  const sites = program.command('sites').description('List the sites of your organization');

  sites
    .command('list')
    .alias('ls')
    .description('List every site of the organization, sorted by name')
    .option('--json', 'print the sites as JSON, as the API returns them')
    .action(async (_options: ReadOptions, command: Command) => {
      const options = command.optsWithGlobals<ReadOptions>();
      await list(context, validateProfileName(options.profile), options.json === true);
    });
}

async function list(context: Context, profile: string, json: boolean): Promise<void> {
  const session = openSession(context, profile);
  const sites = await session.call((client) => client.listSites());

  if (json) {
    context.output.json(sites);
    return;
  }

  if (sites.length === 0) {
    context.output.info('No sites yet. Connect one from the ConstellaWP dashboard.');
    return;
  }

  context.output.table(SITE_COLUMNS, sites);
}

const SITE_COLUMNS: Column<Site>[] = [
  { header: 'Name', value: (site) => site.name },
  { header: 'Address', value: (site) => address(site.url) },
  { header: 'Status', value: (site) => site.status, color: (site, paint) => statusColor(site.status, paint) },
  { header: 'Environment', value: (site) => orEmpty(site.environment) },
  { header: 'WordPress', value: (site) => orEmpty(site.wp_version) },
  { header: 'Last backup', value: (site) => relativeTime(site.last_backup_at) },
  { header: 'Client', value: (site) => orEmpty(site.client?.name) },
];

function statusColor(status: string, paint: Painter): ((text: string) => string) | undefined {
  switch (status) {
    case 'active':
      return paint.green;
    case 'offline':
      return paint.red;
    case 'disconnected':
      return paint.yellow;
    case 'revoked':
      return paint.dim;
    default:
      return undefined;
  }
}
