import { Option, type Command } from 'commander';
import type { Vulnerability, VulnerabilityNotice } from '../../api/types.js';
import { validateProfileName } from '../config.js';
import type { Context } from '../context.js';
import { UsageError } from '../errors.js';
import { relativeTime } from '../format.js';
import { clean, type Painter } from '../output.js';
import { openSession, type ReadOptions } from './shared.js';

const SEVERITIES = ['critical', 'high', 'medium', 'low', 'none'] as const;

interface ListOptions extends ReadOptions {
  status: 'open' | 'resolved';
  severity?: (typeof SEVERITIES)[number];
  limit: string;
}

export function registerVulnerabilities(program: Command, context: Context): void {
  const vulnerabilities = program
    .command('vulnerabilities')
    .alias('vulns')
    .description('List the known vulnerabilities of your sites');
  const { bin } = context;

  vulnerabilities
    .command('list', { isDefault: true })
    .alias('ls')
    .description('List the known vulnerabilities, across the fleet or on one site, newest first')
    .argument('[site]', 'a site: its ID, its domain or an unambiguous part of its name')
    .addOption(new Option('--status <status>', 'open findings, or resolved ones').choices(['open', 'resolved']).default('open'))
    .addOption(new Option('--severity <severity>', 'only the findings of this severity').choices(SEVERITIES))
    .option('--limit <count>', 'how many findings to list, 1 to 1000', '100')
    .option('--json', 'print the findings as JSON, as the API returns them')
    .addHelpText(
      'after',
      `
Findings of one vulnerability are listed together, one line per site. The
notices their sources' licences ask every display to show are printed once,
at the end, and kept in --json on each finding.

Examples:
  ${bin} vulnerabilities
  ${bin} vulnerabilities shop.example.com
  ${bin} vulnerabilities --severity critical --json`,
    )
    .action(async (site: string | undefined, _options: ListOptions, command: Command) => {
      const options = command.optsWithGlobals<ListOptions>();
      await list(context, validateProfileName(options.profile), site, options);
    });
}

async function list(context: Context, profile: string, query: string | undefined, options: ListOptions): Promise<void> {
  const limit = Number(options.limit);

  if (!Number.isInteger(limit) || limit < 1 || limit > 1000) {
    throw new UsageError(`--limit takes a whole number from 1 to 1000, not "${options.limit}".`);
  }

  const session = openSession(context, profile);
  const site = query === undefined ? undefined : await session.site(query);
  const findings = await session.call(
    (client) => client.listVulnerabilities(site?.id ?? null, { status: options.status, severity: options.severity }, { limit }),
    {
      // The API hides vulnerabilities, as a 404, from whoever the dashboard does not show them to.
      notFound: site === undefined ? 'Vulnerabilities are not shown to your account.' : `The site ${clean(site.name)} is no longer there.`,
      notFoundHint: site === undefined ? 'An owner or an admin of the organization can turn them on for members.' : undefined,
      ability: 'vulnerabilities:read',
    },
  );

  if (options.json === true) {
    context.output.json(findings);
    return;
  }

  if (findings.length === 0) {
    const where = site === undefined ? '' : ` on ${clean(site.name)}`;
    context.output.info(options.status === 'open' ? `No open vulnerability${where}.` : `No resolved vulnerability${where}.`);
    return;
  }

  context.output.data(renderFindings(findings, context.output.paint));
}

/**
 * The findings, one block per vulnerability with the sites it was found on,
 * then the notices of their sources, once each. Each block keeps the link to
 * its record, and the notices go with the list they were printed with, as the
 * sources' licences ask.
 */
export function renderFindings(findings: Vulnerability[], paint: Painter): string {
  const records = new Map<string, Vulnerability[]>();

  for (const finding of findings) {
    const key = recordKey(finding);
    records.set(key, [...(records.get(key) ?? []), finding]);
  }

  const notices = new Set(findings.flatMap((finding) => finding.notices.map(noticeText)));
  const blocks = [...records.values()].map((record) => renderRecord(record, paint));

  if (notices.size > 0) {
    blocks.push([...notices].map((notice) => paint.dim(notice)).join('\n'));
  }

  return blocks.join('\n\n');
}

/** What tells one vulnerability from another: its record, else what the finding says of it. */
function recordKey(finding: Vulnerability): string {
  if (finding.record_url !== null) {
    return finding.record_url;
  }

  return finding.cve === null && finding.title === null ? `finding:${finding.id}` : `${finding.cve ?? ''}\n${finding.title ?? ''}`;
}

/** One vulnerability: its severity, title and record, then a line per site it was found on. */
function renderRecord(findings: Vulnerability[], paint: Painter): string {
  const first = findings[0] as Vulnerability;
  const severity = (first.severity ?? 'unrated').toUpperCase();
  const score = first.score === null ? '' : ` ${first.score.toFixed(1)}`;
  const lines = [`${severityColor(first.severity, paint)(`${severity}${score}`)}  ${paint.bold(clean(first.title ?? 'Untitled vulnerability'))}`];

  if (first.cve !== null || first.record_url !== null) {
    lines.push(`  ${[first.cve, first.record_url].filter((value) => value !== null).map((value) => clean(value as string)).join('  ')}`);
  }

  for (const finding of findings) {
    const component = finding.component;
    const what = component.type === 'core' ? 'WordPress' : clean(component.name ?? component.slug ?? component.type);
    const version = component.installed_version ? ` ${clean(component.installed_version)}` : '';
    const slug = component.slug && component.type !== 'core' ? paint.dim(` (${clean(component.slug)})`) : '';
    const when =
      finding.status === 'resolved' ? `resolved ${relativeTime(finding.resolved_at)}` : `open since ${relativeTime(finding.opened_at)}`;

    lines.push(`  ${clean(finding.site.name)}: ${component.type} ${what}${version}${slug}, ${when}`);
  }

  return lines.join('\n');
}

/** "© … — Licence: … (https://…)", whatever shape the notice came in. */
export function noticeText(notice: VulnerabilityNotice | string): string {
  if (typeof notice === 'string') {
    return clean(notice);
  }

  const license = [notice.license, notice.license_url ? `(${notice.license_url})` : null].filter(Boolean).join(' ');

  return clean(license === '' ? notice.notice : `${notice.notice} License: ${license}`);
}

function severityColor(severity: string | null, paint: Painter): (text: string) => string {
  switch (severity) {
    case 'critical':
    case 'high':
      return paint.red;
    case 'medium':
      return paint.yellow;
    default:
      return paint.dim;
  }
}
