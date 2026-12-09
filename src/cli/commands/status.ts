import type { Command } from 'commander';
import type { Overview } from '../../api/types.js';
import { validateProfileName } from '../config.js';
import type { Context } from '../context.js';
import { plural, relativeTime } from '../format.js';
import type { Painter } from '../output.js';
import { openSession, type ReadOptions } from './shared.js';

export function registerStatus(program: Command, context: Context): void {
  program
    .command('status')
    .description('Show the state of the fleet: sites, updates, vulnerabilities, jobs')
    .option('--json', 'print the overview as JSON, as the API returns it')
    .action(async (_options: ReadOptions, command: Command) => {
      const options = command.optsWithGlobals<ReadOptions>();
      await status(context, validateProfileName(options.profile), options.json === true);
    });
}

async function status(context: Context, profile: string, json: boolean): Promise<void> {
  const session = openSession(context, profile);
  const overview = await session.call((client) => client.overview(), { ability: 'sites:read' });

  if (json) {
    context.output.json(overview);
    return;
  }

  for (const [label, value] of overviewLines(overview, context.output.paint)) {
    context.output.data(`${context.output.paint.dim(label.padEnd(16))}${value}`);
  }

  if (overview.attention > 0) {
    const commands = attentionCommands(overview, context.bin);

    context.output.data('');
    context.output.data(
      context.output.paint.yellow(`${plural(overview.attention, 'thing needs', 'things need')} attention.`)
        + (commands.length === 0 ? '' : context.output.paint.dim(` See ${overview.attention === 1 ? 'it' : 'them'} with: ${commands.join(', ')}`)),
    );
  }
}

/** The commands that show what "attention" counts, and only those with something to show. */
export function attentionCommands(overview: Overview, bin: string): string[] {
  const { sites, jobs, vulnerabilities } = overview;

  return [
    sites.offline + sites.disconnected > 0 ? `${bin} sites list` : null,
    jobs.failed_last_24h > 0 ? `${bin} jobs list --status failed` : null,
    (vulnerabilities?.critical ?? 0) + (vulnerabilities?.high ?? 0) > 0 ? `${bin} vulnerabilities` : null,
  ].filter((command): command is string => command !== null);
}

/** The overview as label and value pairs, for the terminal. */
export function overviewLines(overview: Overview, paint: Painter): [string, string][] {
  const { sites, pending_updates: updates, jobs } = overview;
  const states = (
    [
      ['online', sites.online, paint.green],
      ['offline', sites.offline, paint.red],
      ['unreachable', sites.unreachable, paint.red],
      ['disconnected', sites.disconnected, paint.yellow],
      ['revoked', sites.revoked, paint.dim],
    ] as const
  )
    .filter(([, count]) => count > 0)
    .map(([name, count, color]) => color(`${count} ${name}`));

  const lines: [string, string][] = [
    ['Sites', `${sites.total}${states.length > 0 ? ` (${states.join(', ')})` : ''}`],
    [
      'Updates',
      updates.total === 0
        ? 'none pending'
        : `${plural(updates.total, 'update')} pending on ${plural(updates.sites, 'site')}`,
    ],
  ];

  if (overview.agent_updates > 0) {
    lines.push(['Agent', `an update is available on ${plural(overview.agent_updates, 'site')}`]);
  }

  if (overview.vulnerabilities !== null) {
    const counts = overview.vulnerabilities;
    const parts = (
      [
        ['critical', counts.critical, paint.red],
        ['high', counts.high, paint.red],
        ['medium', counts.medium, paint.yellow],
        ['low', counts.low, (text: string) => text],
        ['none', counts.none, paint.dim],
        ['unrated', counts.unrated, paint.dim],
      ] as const
    )
      .filter(([, count]) => (count ?? 0) > 0)
      .map(([name, count, color]) => color(`${count} ${name}`));

    lines.push(['Vulnerabilities', parts.length > 0 ? `${parts.join(', ')} (open)` : 'none open']);
  }

  const failed = jobs.failed_last_24h > 0 ? paint.red(`${jobs.failed_last_24h} failed`) : '0 failed';
  lines.push(['Jobs', `${jobs.running} running, ${failed} in the last 24 hours`]);
  lines.push(['As of', relativeTime(overview.generated_at)]);

  return lines;
}
