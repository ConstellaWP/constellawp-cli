/**
 * Where a token is sent. ConstellaWP runs in regional cells
 * (`ca.constellawp.com`, later `eu.`, `us.`…), and a token says which cell
 * issued it: `12|cwp_ca_…`. Tokens issued before regions reached the prefix
 * (`12|cwp_…`) belong to the `ca` cell.
 *
 * `app.constellawp.com` is a router for browsers, never an API host.
 */

export const DEFAULT_REGION = 'ca';
export const ROOT_DOMAIN = 'constellawp.com';

/** `<id>|cwp_<region>_<secret>` or `<id>|cwp_<secret>`; a secret never holds `_`. */
const TOKEN_PATTERN = /^(\d+)\|cwp_(?:([a-z]{2})_)?([A-Za-z0-9]+)$/;

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

/** A value that cannot be used as a ConstellaWP token or API address. */
export class ConfigurationError extends Error {
  override name = 'ConfigurationError';
}

export interface ParsedToken {
  /** The numeric ID before `|`. */
  id: string;
  /** The region named in the prefix, or `undefined` for a token without one. */
  region: string | undefined;
}

/** Reads the parts of a token, or throws a `ConfigurationError` that says what is wrong. */
export function parseToken(token: string): ParsedToken {
  const match = TOKEN_PATTERN.exec(token);

  if (!match) {
    throw new ConfigurationError(
      'This does not look like a ConstellaWP API token. A token looks like 12|cwp_… '
        + '(a number, a vertical bar, then the secret): copy it whole from Settings → API tokens.',
    );
  }

  return { id: match[1] as string, region: match[2] };
}

/** `https://<region>.constellawp.com`, `ca` when the token names no region. */
export function originForToken(token: string): string {
  const { region } = parseToken(token);
  return `https://${region ?? DEFAULT_REGION}.${ROOT_DOMAIN}`;
}

/**
 * Checks an API address given by hand (`CONSTELLAWP_API_URL`, a development
 * instance) and returns its origin. HTTPS is required except on this computer.
 */
export function normalizeApiUrl(value: string): string {
  let url: URL;

  try {
    url = new URL(value.trim());
  } catch {
    throw new ConfigurationError(`The API address "${value}" is not a valid URL.`);
  }

  const host = url.hostname.toLowerCase();
  const isLoopback = LOOPBACK_HOSTS.has(host) || host.endsWith('.localhost');

  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLoopback)) {
    throw new ConfigurationError(
      `The API address ${url.origin} must use https:// (plain http:// is accepted for localhost only).`,
    );
  }

  if (url.username !== '' || url.password !== '') {
    throw new ConfigurationError('The API address must not contain a user name or a password.');
  }

  if ((url.pathname !== '/' && url.pathname !== '') || url.search !== '' || url.hash !== '') {
    throw new ConfigurationError(
      `The API address must be an origin only, such as https://ca.constellawp.com, without "${url.pathname}${url.search}${url.hash}".`,
    );
  }

  if (host === `app.${ROOT_DOMAIN}`) {
    throw new ConfigurationError(
      `app.${ROOT_DOMAIN} only routes browsers to their cell. Use the cell address instead, such as https://ca.${ROOT_DOMAIN}.`,
    );
  }

  return url.origin;
}

/**
 * The origin to send a token to: the address given by hand when there is one,
 * otherwise the cell named by the token. The token is checked either way.
 */
export function resolveApiOrigin(token: string, apiUrl?: string | null): string {
  const origin = originForToken(token);

  if (apiUrl !== undefined && apiUrl !== null && apiUrl.trim() !== '') {
    return normalizeApiUrl(apiUrl);
  }

  return origin;
}

/** `12|cwp_ca_…a1b2`: enough to tell tokens apart, never enough to use one. */
export function maskToken(token: string): string {
  const bar = token.indexOf('|');
  const prefix = /^(\d+\|cwp_(?:[a-z]{2}_)?)/.exec(token)?.[1];
  const tail = token.slice(-4);

  if (prefix !== undefined && token.length >= prefix.length + 8) {
    return `${prefix}…${tail}`;
  }

  return bar >= 0 ? `${token.slice(0, bar + 1)}…` : '…';
}
