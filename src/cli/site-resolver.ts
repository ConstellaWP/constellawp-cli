import type { Site } from '../api/types.js';
import { CliError, ExitCode, UsageError } from './errors.js';
import { address } from './format.js';
import { clean } from './output.js';

const SHOWN_CANDIDATES = 10;

/**
 * Finds the site a command line names: by ID, then by domain, then by name,
 * then by an unambiguous part of the name. Each step that matches several
 * sites stops with the list, instead of guessing.
 */
export function findSite(sites: Site[], query: string, bin = 'constellawp'): Site {
  const wanted = query.trim();

  if (wanted === '') {
    throw new UsageError('Name a site: its ID, its domain or part of its name.');
  }

  const lower = wanted.toLowerCase();
  const domain = normalizeAddress(wanted);

  const steps: Site[][] = [
    sites.filter((site) => site.id.toLowerCase() === lower),
    sites.filter((site) => normalizeAddress(site.url) === domain),
    sites.filter((site) => site.name.toLowerCase() === lower),
    sites.filter((site) => site.name.toLowerCase().includes(lower)),
  ];

  for (const matches of steps) {
    if (matches.length === 1) {
      return matches[0] as Site;
    }

    if (matches.length > 1) {
      throw ambiguous(wanted, matches);
    }
  }

  throw new CliError(`No site matches "${clean(wanted)}".`, ExitCode.NotFound, `List your sites with: ${bin} sites list`);
}

/** `shop.example.com/blog` for `https://www.shop.example.com/blog/`. */
export function normalizeAddress(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//, '')
    .replace(/[?#].*$/, '')
    .replace(/\/+$/, '')
    .replace(/^www\./, '');
}

function ambiguous(query: string, matches: Site[]): CliError {
  const shown = matches.slice(0, SHOWN_CANDIDATES);
  const width = Math.max(...shown.map((site) => clean(site.name).length));
  const addressWidth = Math.max(...shown.map((site) => clean(address(site.url)).length));
  const lines = shown.map(
    (site) => `  ${clean(site.name).padEnd(width)}  ${clean(address(site.url)).padEnd(addressWidth)}  ${site.id}`,
  );

  if (matches.length > SHOWN_CANDIDATES) {
    lines.push(`  … and ${matches.length - SHOWN_CANDIDATES} more`);
  }

  return new UsageError(
    `"${clean(query)}" matches ${matches.length} sites:\n${lines.join('\n')}`,
    'Name the site by its domain or its ID instead.',
  );
}
