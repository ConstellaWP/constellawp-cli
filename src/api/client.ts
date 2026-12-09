/**
 * ConstellaWP API v1 client.
 *
 * Self-contained on purpose: it imports nothing from the command-line layer
 * and needs nothing beyond the global `fetch`, so the Raycast extension can
 * reuse it as it is. The token and the address come in as parameters.
 */

import { resolveApiOrigin } from './host.js';
import type {
  Backup,
  DownloadUrl,
  ExtensionRow,
  FleetUpdateRow,
  Job,
  JobAccepted,
  JobReference,
  Me,
  Overview,
  Paginated,
  Site,
  SiteUpdates,
  UpdateRequest,
  UpdatesAccepted,
  Vulnerability,
} from './types.js';

export const API_PREFIX = '/api/v1';
export const DEFAULT_TIMEOUT_MS = 30_000;

/** Attempts after a 429 on a read before giving up. */
const MAX_RATE_LIMIT_RETRIES = 3;
/** A `Retry-After` longer than this is reported instead of waited for. */
const MAX_RETRY_AFTER_SECONDS = 60;
/** Stops a list whose `links.next` never ends. */
const MAX_PAGES = 1_000;
/** Attempts after a lost answer to an action sent with an `Idempotency-Key`. */
const MAX_ACTION_RETRIES = 2;

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

/**
 * A request the API refused, or that never got an answer.
 *
 * `status` is the HTTP status, or 0 when there was no usable answer; `code`
 * is then one of `timeout`, `network_error`, `redirect`, `foreign_link`,
 * `invalid_response` or `pagination_loop`. Otherwise `code` is the stable
 * code the API sends with the error, when it sends one.
 */
export class ApiError extends Error {
  override name = 'ApiError';

  /** Validation messages by field, for a 422. */
  readonly errors: Record<string, string[]> | undefined;
  /** Seconds the API asked to wait, for a 429. */
  readonly retryAfterSeconds: number | undefined;

  constructor(
    readonly status: number,
    readonly code: string | undefined,
    message: string,
    readonly job?: JobReference,
    extra: { errors?: Record<string, string[]>; retryAfterSeconds?: number; cause?: unknown } = {},
  ) {
    super(message, extra.cause === undefined ? undefined : { cause: extra.cause });
    this.errors = extra.errors;
    this.retryAfterSeconds = extra.retryAfterSeconds;
  }
}

export interface ApiClientOptions {
  /** The whole token, `12|cwp_…`. */
  token: string;
  /** An address given by hand (development instance). Otherwise read from the token. */
  apiUrl?: string | null | undefined;
  /** `ConstellaWP-CLI/1.0.0 (Node/22.12.0; darwin)`: shown as "last used" by ConstellaWP. */
  userAgent: string;
  /** Language of the error messages. */
  language?: string;
  timeoutMs?: number;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

export interface RequestOptions {
  body?: unknown;
  query?: Record<string, string | number | boolean | null | undefined>;
  idempotencyKey?: string;
  signal?: AbortSignal;
}

export interface PaginateOptions {
  query?: RequestOptions['query'];
  /** Items per page, 1 to 100. Carried over to every page. */
  perPage?: number;
  /** Stop once this many items are read; every page otherwise. */
  limit?: number;
  signal?: AbortSignal;
}

export interface ActionOptions {
  /**
   * Makes the action safe to send again: the API answers a repeat of it,
   * within a day, with its first answer. The client then retries an action
   * whose answer was lost (no answer, timeout, 502 to 504), with the same key.
   */
  idempotencyKey?: string;
  signal?: AbortSignal;
}

export type SiteFilters = {
  search?: string;
  client?: string;
  tag?: string;
  environment?: 'production' | 'staging' | 'development' | 'local';
  state?: 'online' | 'offline' | 'unreachable' | 'disconnected' | 'revoked';
  has_updates?: boolean;
  has_vulnerabilities?: boolean;
};

export type JobFilters = {
  /** A site ID. */
  site?: string;
  status?: 'queued' | 'running' | 'success' | 'warning' | 'failed';
  type?: string;
};

export type VulnerabilityFilters = {
  /** Open findings by default; `resolved` for the history. */
  status?: 'open' | 'resolved';
  severity?: 'critical' | 'high' | 'medium' | 'low' | 'none';
};

interface RawResponse {
  status: number;
  headers: Headers;
  text: string;
  redirected: boolean;
}

export class ApiClient {
  /** `https://ca.constellawp.com`: the only origin this client sends the token to. */
  readonly origin: string;

  readonly #token: string;
  readonly #userAgent: string;
  readonly #language: string;
  readonly #timeoutMs: number;
  readonly #fetch: typeof fetch;
  readonly #sleep: (ms: number) => Promise<void>;

  constructor(options: ApiClientOptions) {
    this.origin = resolveApiOrigin(options.token, options.apiUrl);
    this.#token = options.token;
    this.#userAgent = options.userAgent;
    this.#language = options.language ?? 'en';
    this.#timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.#fetch = options.fetch ?? globalThis.fetch.bind(globalThis);
    this.#sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  /** The account, organization and abilities of the token. */
  me(signal?: AbortSignal): Promise<Me> {
    return this.request<Me>('GET', '/me', { signal });
  }

  /** The state of the fleet in one call. */
  overview(signal?: AbortSignal): Promise<Overview> {
    return this.request<Overview>('GET', '/overview', { signal });
  }

  /** Every site the token reaches, sorted by name. The list is not paginated. */
  async listSites(filters: SiteFilters = {}, signal?: AbortSignal): Promise<Site[]> {
    const payload = await this.request<Paginated<Site> | Site[] | undefined>('GET', '/sites', { query: filters, signal });

    if (Array.isArray(payload)) {
      return payload;
    }

    return payload?.data ?? [];
  }

  async getSite(siteId: string, signal?: AbortSignal): Promise<Site> {
    return unwrap(await this.request<{ data: Site }>('GET', `/sites/${encodeURIComponent(siteId)}`, { signal }));
  }

  /** What waits to be updated on a site, and what a backup first would need. */
  siteUpdates(siteId: string, signal?: AbortSignal): Promise<SiteUpdates> {
    return this.request<SiteUpdates>('GET', `/sites/${encodeURIComponent(siteId)}/updates`, { signal });
  }

  /** The sites with updates waiting. Not paginated. */
  async fleetUpdates(signal?: AbortSignal): Promise<FleetUpdateRow[]> {
    return (await this.request<Paginated<FleetUpdateRow> | undefined>('GET', '/updates', { signal }))?.data ?? [];
  }

  /** Every site where a plugin or a theme is installed, and whether it is up to date. Not paginated. */
  async extensionUpdates(
    extension: { plugin: string } | { theme: string },
    signal?: AbortSignal,
  ): Promise<ExtensionRow[]> {
    return (await this.request<Paginated<ExtensionRow> | undefined>('GET', '/updates', { query: extension, signal }))?.data ?? [];
  }

  /** Starts updates on a site. `backup_first` must say yes or no. */
  runUpdates(siteId: string, body: UpdateRequest, options: ActionOptions = {}): Promise<UpdatesAccepted> {
    return this.action<UpdatesAccepted>(`/sites/${encodeURIComponent(siteId)}/updates`, body, options);
  }

  /** Every backup of a site, newest first, all pages read. */
  listBackups(siteId: string, options: PaginateOptions = {}): Promise<Backup[]> {
    return this.paginate<Backup>(`/sites/${encodeURIComponent(siteId)}/backups`, {
      perPage: 100,
      ...options,
    });
  }

  /** Starts a full backup of a site. */
  createBackup(siteId: string, body: { description?: string } = {}, options: ActionOptions = {}): Promise<JobAccepted> {
    return this.action<JobAccepted>(`/sites/${encodeURIComponent(siteId)}/backups`, body, options);
  }

  /** A presigned link to a backup archive, valid two hours. */
  createDownloadUrl(siteId: string, backupId: string, signal?: AbortSignal): Promise<DownloadUrl> {
    return this.request<DownloadUrl>(
      'POST',
      `/sites/${encodeURIComponent(siteId)}/backups/${encodeURIComponent(backupId)}/download-url`,
      { signal },
    );
  }

  /** Jobs, newest first. Reads every page unless `limit` stops it earlier. */
  listJobs(filters: JobFilters = {}, options: Omit<PaginateOptions, 'query'> = {}): Promise<Job[]> {
    return this.paginate<Job>('/jobs', { perPage: pageSize(options.limit), ...options, query: filters });
  }

  async getJob(jobId: string, signal?: AbortSignal): Promise<Job> {
    return unwrap(await this.request<{ data: Job }>('GET', `/jobs/${encodeURIComponent(jobId)}`, { signal }));
  }

  /** Starts a failed job again. The API answers with the job, queued once more. */
  retryJob(jobId: string, options: ActionOptions = {}): Promise<JobAccepted> {
    return this.action<JobAccepted>(`/jobs/${encodeURIComponent(jobId)}/retry`, undefined, options);
  }

  /** Known vulnerabilities, across the fleet or on one site, newest first. */
  listVulnerabilities(
    siteId: string | null,
    filters: VulnerabilityFilters = {},
    options: Omit<PaginateOptions, 'query'> = {},
  ): Promise<Vulnerability[]> {
    const path = siteId === null ? '/vulnerabilities' : `/sites/${encodeURIComponent(siteId)}/vulnerabilities`;

    return this.paginate<Vulnerability>(path, { perPage: pageSize(options.limit), ...options, query: filters });
  }

  /**
   * Sends an action (`POST`). With an idempotency key, an action whose answer
   * never came is sent again with the same key, so it runs once at most.
   * A refusal is never retried: the API answered.
   */
  async action<T>(path: string, body: unknown, options: ActionOptions = {}): Promise<T> {
    const request: RequestOptions = { body, idempotencyKey: options.idempotencyKey, signal: options.signal };

    for (let attempt = 0; ; attempt += 1) {
      try {
        return await this.request<T>('POST', path, request);
      } catch (error) {
        if (options.idempotencyKey === undefined || attempt >= MAX_ACTION_RETRIES || !answerWasLost(error)) {
          throw error;
        }

        await this.#sleep((attempt + 1) * 1000);
      }
    }
  }

  /** Calls `path`, relative to `/api/v1`, and returns the decoded JSON body. */
  request<T>(method: HttpMethod, path: string, options: RequestOptions = {}): Promise<T> {
    return this.#send<T>(method, this.url(path, options.query), options);
  }

  /**
   * Reads a `{data, links: {next}}` list to the end. `links.next` is followed
   * only while it stays on this client's origin: the token never leaves it.
   */
  async paginate<T>(path: string, options: PaginateOptions = {}): Promise<T[]> {
    const query = { ...options.query };

    if (options.perPage !== undefined) {
      query.per_page = options.perPage;
    }

    const items: T[] = [];
    const seen = new Set<string>();
    let url: URL | null = this.url(path, query);

    while (url !== null) {
      if (seen.has(url.href) || seen.size >= MAX_PAGES) {
        throw new ApiError(0, 'pagination_loop', `The API kept sending the same pages of ${path}; the list stops here.`);
      }

      seen.add(url.href);

      const page: Paginated<T> | undefined = await this.#send<Paginated<T> | undefined>('GET', url, {
        signal: options.signal,
      });

      items.push(...(page?.data ?? []));

      if (options.limit !== undefined && items.length >= options.limit) {
        return items.slice(0, options.limit);
      }

      url = this.#nextPage(page?.links?.next, options.perPage);
    }

    return items;
  }

  /** `https://<origin>/api/v1<path>?<query>` */
  url(path: string, query: RequestOptions['query'] = {}): URL {
    if (!path.startsWith('/')) {
      throw new TypeError(`API paths start with "/": ${path}`);
    }

    const url = new URL(`${API_PREFIX}${path}`, this.origin);

    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined && value !== null) {
        url.searchParams.set(key, String(value));
      }
    }

    return url;
  }

  #nextPage(next: string | null | undefined, perPage: number | undefined): URL | null {
    if (next === undefined || next === null || next === '') {
      return null;
    }

    let url: URL;

    try {
      url = new URL(next, this.origin);
    } catch {
      throw new ApiError(0, 'invalid_response', 'The API sent a next page link that is not a URL.');
    }

    if (url.origin !== this.origin) {
      throw new ApiError(
        0,
        'foreign_link',
        `The API pointed the next page to ${url.origin}, not ${this.origin}. `
          + 'The token is never sent to another address, so the list stops here.',
      );
    }

    // Laravel's paginator links carry `page` only: keep the page size we asked for.
    if (perPage !== undefined && !url.searchParams.has('per_page')) {
      url.searchParams.set('per_page', String(perPage));
    }

    return url;
  }

  async #send<T>(method: HttpMethod, url: URL, options: RequestOptions): Promise<T> {
    if (url.origin !== this.origin) {
      throw new ApiError(0, 'foreign_link', `Refusing to send the token to ${url.origin}.`);
    }

    for (let attempt = 0; ; attempt += 1) {
      const response = await this.#fetchOnce(method, url, options);

      if (response.status === 429 && method === 'GET' && attempt < MAX_RATE_LIMIT_RETRIES) {
        const wait = retryAfterSeconds(response.headers);

        if (wait === undefined || wait <= MAX_RETRY_AFTER_SECONDS) {
          await this.#sleep((wait ?? attempt + 1) * 1000);
          continue;
        }
      }

      return this.#decode<T>(response);
    }
  }

  async #fetchOnce(method: HttpMethod, url: URL, options: RequestOptions): Promise<RawResponse> {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.#token}`,
      Accept: 'application/json',
      'Accept-Language': this.#language,
      'User-Agent': this.#userAgent,
    };

    let body: string | undefined;

    if (options.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(options.body);
    }

    if (options.idempotencyKey !== undefined) {
      headers['Idempotency-Key'] = options.idempotencyKey;
    }

    const timeout = AbortSignal.timeout(this.#timeoutMs);
    const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;

    try {
      // A redirect is never followed: it would carry the token to another address.
      const response = await this.#fetch(url, { method, headers, body, signal, redirect: 'manual' });
      const text = await response.text();

      return {
        status: response.status,
        headers: response.headers,
        text,
        redirected: response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400),
      };
    } catch (error) {
      if (options.signal?.aborted) {
        throw options.signal.reason ?? error;
      }

      if (timeout.aborted) {
        throw new ApiError(
          0,
          'timeout',
          `${url.host} did not answer within ${Math.round(this.#timeoutMs / 1000)} s.`,
          undefined,
          { cause: error },
        );
      }

      throw new ApiError(0, 'network_error', `Could not reach ${url.host}: ${describeNetworkError(error)}.`, undefined, {
        cause: error,
      });
    }
  }

  #decode<T>(response: RawResponse): T {
    const host = new URL(this.origin).host;

    if (response.redirected) {
      const location = response.headers.get('location');

      throw new ApiError(
        response.status,
        'redirect',
        `${host} answered with a redirect${location ? ` to ${location}` : ''} instead of the API. `
          + 'Check the API address: redirects are not followed with a token.',
      );
    }

    if (response.status >= 200 && response.status < 300) {
      if (response.text.trim() === '') {
        return undefined as T;
      }

      try {
        return JSON.parse(response.text) as T;
      } catch {
        throw new ApiError(response.status, 'invalid_response', `${host} answered with something other than JSON.`);
      }
    }

    const payload = parseJsonObject(response.text);
    const message = stringField(payload, 'message') ?? stringField(payload, 'error') ?? `HTTP ${response.status}`;
    const job = payload?.job;

    throw new ApiError(
      response.status,
      stringField(payload, 'code'),
      message,
      isObject(job) && typeof job.id === 'string' ? (job as JobReference) : undefined,
      {
        errors: isObject(payload?.errors) ? (payload.errors as Record<string, string[]>) : undefined,
        retryAfterSeconds: response.status === 429 ? retryAfterSeconds(response.headers) : undefined,
      },
    );
  }
}

/** An action whose outcome is unknown: sent again with the same key, it runs once at most. */
function answerWasLost(error: unknown): boolean {
  if (!(error instanceof ApiError)) {
    return false;
  }

  return (
    error.code === 'timeout'
    || error.code === 'network_error'
    || error.code === 'idempotency_in_progress'
    || error.status === 502
    || error.status === 503
    || error.status === 504
  );
}

/** The page size for a list read up to `limit` items: no larger than needed, 100 at most. */
function pageSize(limit: number | undefined): number {
  return limit === undefined ? 100 : Math.min(Math.max(Math.trunc(limit), 1), 100);
}

/** `{data: …}` → `…`, refusing an answer without it. */
function unwrap<T>(payload: { data: T } | undefined): T {
  if (payload === undefined || payload === null || typeof payload !== 'object' || !('data' in payload)) {
    throw new ApiError(0, 'invalid_response', 'The API answered without the expected data.');
  }

  return payload.data;
}

/** `Retry-After` in seconds, from a number of seconds or an HTTP date. */
export function retryAfterSeconds(headers: Headers): number | undefined {
  const value = headers.get('retry-after')?.trim();

  if (value === undefined || value === '') {
    return undefined;
  }

  if (/^\d+$/.test(value)) {
    return Number(value);
  }

  const date = Date.parse(value);

  if (Number.isNaN(date)) {
    return undefined;
  }

  return Math.max(0, Math.ceil((date - Date.now()) / 1000));
}

function describeNetworkError(error: unknown): string {
  const cause = isObject(error) ? error.cause : undefined;

  if (isObject(cause) && typeof cause.code === 'string') {
    return cause.code;
  }

  if (error instanceof Error && error.message !== '') {
    return error.message;
  }

  return 'the connection failed';
}

function parseJsonObject(text: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(text);
    return isObject(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

function stringField(payload: Record<string, unknown> | undefined, key: string): string | undefined {
  const value = payload?.[key];
  return typeof value === 'string' && value !== '' ? value : undefined;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
