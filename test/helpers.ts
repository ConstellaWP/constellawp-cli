import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { createServer, type IncomingHttpHeaders, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Backup, Job, Me, Overview, PendingItem, Site, SiteUpdates, Vulnerability } from '../src/api/types.js';

export const TOKEN = `1|cwp_${'a1B2c3D4e5'.repeat(4)}0f1e2d3c`;
export const OTHER_TOKEN = `2|cwp_${'Zz9Yy8Xx7W'.repeat(4)}9a8b7c6d`;

export interface RecordedRequest {
  method: string;
  url: string;
  headers: IncomingHttpHeaders;
  body: string;
}

export interface MockServer {
  origin: string;
  requests: RecordedRequest[];
  close(): Promise<void>;
}

export type Handler = (request: RecordedRequest, response: ServerResponse) => void | Promise<void>;

/** A plain HTTP server on 127.0.0.1 that records every request it receives. */
export async function startServer(handler: Handler): Promise<MockServer> {
  const requests: RecordedRequest[] = [];

  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const recorded = {
        method: req.method ?? 'GET',
        url: req.url ?? '/',
        headers: req.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      };
      requests.push(recorded);
      Promise.resolve(handler(recorded, res)).catch((error: unknown) => {
        res.statusCode = 500;
        res.end(String(error));
      });
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();

  if (address === null || typeof address === 'string') {
    throw new Error('The mock server has no port.');
  }

  return {
    origin: `http://127.0.0.1:${address.port}`,
    requests,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

export function sendJson(response: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  response.writeHead(status, { 'Content-Type': 'application/json', ...headers });
  response.end(JSON.stringify(body));
}

export const ME: Me = {
  user: { id: 'u-1', name: 'Alex Martin', email: 'alex@example.com', role: 'admin' },
  organization: { id: 'o-1', name: 'Example Agency', region: 'ca', plan: 'team' },
  abilities: ['sites:read', 'backups:read', 'backups:download'],
};

export function site(id: string, name: string, url: string): Site {
  return {
    id,
    name,
    url,
    status: 'active',
    wp_version: '6.9.1',
    php_version: '8.3.14',
    site_icon_url: null,
    is_multisite: false,
    environment: 'production',
    main_site_id: null,
    backups_count: 0,
    last_backup_at: null,
    client: null,
    tags: [],
    connection_state: 'online',
    last_seen_at: '2026-12-08T10:00:00Z',
    agent_version: '1.20.0',
    agent_update_available: false,
    pending_updates: { core: 0, plugins: 2, themes: 1, translations: 0, total: 3 },
    open_vulnerabilities: 0,
    last_full_backup_at: null,
    read_only: false,
    busy: false,
    dashboard_url: `https://ca.constellawp.com/sites/${id}`,
    admin_url: `${url.replace(/\/+$/, '')}/wp-admin/`,
  };
}

export function backup(id: string, createdAt: string, scope = 'full'): Backup {
  return {
    id,
    created_at: createdAt,
    size_bytes: 734_003_200,
    scope,
    parent_backup_id: null,
    expires_at: null,
    origin: 'policy',
    destination: { id: 'd-1', name: 'Backblaze EU', provider: 'b2' },
    destinations: [{ id: 'd-1', name: 'Backblaze EU', provider: 'b2' }],
    manifest: {
      format: 2,
      min_agent_version: '1.5.0',
      scope,
      wp_version: '6.9.1',
      php_version: '8.3.14',
      plugin_version: '1.20.0',
      safety: false,
    },
  };
}

export const SITES: Site[] = [
  site('11111111-1111-4111-8111-111111111111', 'Example Shop', 'https://shop.example.com'),
  site('22222222-2222-4222-8222-222222222222', 'Example Blog', 'https://www.blog.example.com/'),
  site('33333333-3333-4333-8333-333333333333', 'Atelier Nord', 'https://atelier-nord.example'),
];

export const [SHOP, BLOG, ATELIER] = SITES as [Site, Site, Site];

/** How a job started on a site ends, in the fake API: after one "running" answer. */
export type Outcome = 'success' | 'warning' | 'failed' | 'never';

const DEFAULT_OUTCOMES: Record<string, Outcome> = {
  [SHOP.id]: 'success',
  [BLOG.id]: 'failed',
  [ATELIER.id]: 'warning',
};

export function job(id: string, siteOf: Site, overrides: Partial<Job> = {}): Job {
  return {
    id,
    site_id: siteOf.id,
    site_name: siteOf.name,
    type: 'backup',
    type_label: 'Backup',
    agent_update: false,
    status: 'queued',
    progress: null,
    progress_message: null,
    current_item: null,
    waiting_for_backup: false,
    updated_count: null,
    failed_count: null,
    blocked_count: null,
    error: null,
    reasons: null,
    created_at: '2026-12-08T10:00:00Z',
    started_at: null,
    finished_at: null,
    duration: null,
    dashboard_url: `https://ca.constellawp.com/jobs/${id}`,
    origin: { via: 'api', token_id: 1, token_name: 'CLI' },
    poll_after_seconds: 1,
    ...overrides,
  };
}

/** The states a job goes through on each `GET /jobs/{id}`, the last one repeated. */
function lifecycle(start: Job, outcome: Outcome): Job[] {
  const running = { ...start, status: 'running', progress: 50, progress_message: 'Working', started_at: '2026-12-08T10:00:05Z' };
  const over = { poll_after_seconds: null, finished_at: '2026-12-08T10:03:17Z', duration: '3 min 12 s', progress: 100 };
  const isUpdate = start.type !== 'backup';

  switch (outcome) {
    case 'success':
      return [running, { ...running, ...over, status: 'success', ...(isUpdate ? { updated_count: 2, failed_count: 0, blocked_count: 0 } : {}) }];
    case 'warning':
      return [
        running,
        { ...running, ...over, status: 'warning', updated_count: 1, failed_count: 1, blocked_count: 0, reasons: { 'aurora-gallery': 'Requires PHP 8.4' } },
      ];
    case 'failed':
      return [running, { ...running, ...over, status: 'failed', error: 'Could not reach the site' }];
    case 'never':
      return [running];
  }
}

export const OVERVIEW: Overview = {
  sites: { total: 3, online: 2, offline: 0, disconnected: 1, unreachable: 0, revoked: 0 },
  pending_updates: { sites: 2, total: 7 },
  agent_updates: 1,
  vulnerabilities: { critical: 1, high: 0, medium: 2, low: 0, none: 0, unrated: 0 },
  jobs: { running: 1, failed_last_24h: 2 },
  attention: 4,
  generated_at: '2026-12-08T10:00:00Z',
};

export function siteUpdates(overrides: Partial<SiteUpdates> = {}): SiteUpdates {
  const item = (slug: string, name: string, installed: string, available: string, extra: Partial<PendingItem> = {}): PendingItem => ({
    slug,
    file: `${slug}/${slug}.php`,
    name,
    installed,
    available,
    active: true,
    package_available: true,
    blocked_by: null,
    blocked_after_core_update: null,
    ...extra,
  });

  return {
    core: { installed: '6.9.1', available: '6.9.2', managed_by_host: false },
    plugins: [
      item('nordic-forms', 'Nordic Forms', '4.2.1', '4.3.0'),
      item('aurora-gallery', 'Aurora Gallery', '2.8.0', '2.9.2', { blocked_by: 'Requires PHP 8.4', active: false }),
    ],
    themes: [{ ...item('aube', 'Aube', '1.4.0', '1.5.0'), file: null }],
    translations: 4,
    total: 7,
    last_inventory_at: '2026-12-08T08:00:00Z',
    updates_unavailable: null,
    last_full_backup_at: null,
    backup_possible: true,
    ...overrides,
  };
}

export const VULNERABILITY: Vulnerability = {
  id: 'v-1',
  site: { id: ATELIER.id, name: ATELIER.name },
  component: { type: 'plugin', slug: 'aurora-gallery', name: 'Aurora Gallery', installed_version: '2.8.0' },
  title: 'Aurora Gallery <= 2.9.1 - Stored Cross-Site Scripting',
  severity: 'medium',
  score: 6.4,
  cve: 'CVE-2026-0001',
  record_url: 'https://www.wordfence.com/threat-intel/vulnerabilities/id/example',
  notices: [
    { holder: 'defiant', notice: 'Copyright 2026 Defiant Inc.', license: 'Defiant licence', license_url: 'https://example.com/licence' },
    { holder: 'mitre', notice: 'Copyright MITRE.', license: null, license_url: null },
  ],
  status: 'open',
  opened_at: '2026-12-06T10:00:00Z',
  resolved_at: null,
};

/** Across the fleet: the same vulnerability on two sites, and another with no CVE. */
export const FLEET_VULNERABILITIES: Vulnerability[] = [
  VULNERABILITY,
  { ...VULNERABILITY, id: 'v-2', site: { id: SHOP.id, name: SHOP.name }, component: { ...VULNERABILITY.component, installed_version: '2.9.0' } },
  {
    ...VULNERABILITY,
    id: 'v-3',
    component: { type: 'theme', slug: 'aube', name: 'Aube', installed_version: '1.4.0' },
    title: 'Aube <= 1.4.0 - Missing Authorization',
    severity: 'low',
    score: 4.3,
    cve: null,
    record_url: 'https://www.wordfence.com/threat-intel/vulnerabilities/id/aube',
    notices: [VULNERABILITY.notices[0] as Vulnerability['notices'][number]],
  },
];

export interface FakeApiOptions {
  backups?: Record<string, Backup[]>;
  token?: string;
  /** Jobs already there, newest first. */
  jobs?: Job[];
  /** How the jobs started on each site end; see DEFAULT_OUTCOMES. */
  outcomes?: Record<string, Outcome>;
  updates?: Record<string, SiteUpdates>;
  /** The bytes served as a backup archive, under /storage/. */
  archive?: Buffer;
  /** Ends the first archive answer after this many bytes, to test resuming. */
  cutArchiveAt?: number;
  /** Answers the first POST to each action with this status, before doing it (a lost answer). */
  failFirstAction?: number;
}

export interface FakeApi extends MockServer {
  /** Every job the fake knows, by ID. */
  jobs: Map<string, Job>;
  /** Idempotency keys received on actions, in order. */
  keys: string[];
}

/**
 * A small imitation of the ConstellaWP API v1: one valid token, the three
 * sites above, lists paginated like Laravel does (`links.next` carries
 * `page` only, as an absolute URL), jobs that advance one state per read,
 * idempotent actions, and an archive served with Range requests.
 */
export async function startFakeApi(options: FakeApiOptions = {}): Promise<FakeApi> {
  const backups = options.backups ?? {};
  const token = options.token ?? TOKEN;
  const outcomes = { ...DEFAULT_OUTCOMES, ...options.outcomes };
  const jobs = new Map<string, Job>((options.jobs ?? []).map((item) => [item.id, item]));
  const order: string[] = (options.jobs ?? []).map((item) => item.id);
  const scripts = new Map<string, Job[]>();
  const replies = new Map<string, { status: number; body: unknown }>();
  const keys: string[] = [];
  const failed = new Set<string>();
  let archiveRequests = 0;
  let counter = 0;
  let origin = '';

  const newJob = (siteOf: Site, overrides: Partial<Job>): Job => {
    counter += 1;
    const created = job(`aaaaaaaa-0000-4000-8000-${String(counter).padStart(12, '0')}`, siteOf, overrides);
    jobs.set(created.id, created);
    order.unshift(created.id);
    scripts.set(created.id, lifecycle(created, outcomes[siteOf.id] ?? 'success'));
    return created;
  };

  const page = <T>(url: URL, all: T[], defaultPerPage: number) => {
    const perPage = Math.min(Math.max(Number(url.searchParams.get('per_page') ?? defaultPerPage), 1), 100);
    const current = Math.max(Number(url.searchParams.get('page') ?? 1), 1);
    const items = all.slice((current - 1) * perPage, current * perPage);
    const rest = new URLSearchParams(url.searchParams);
    rest.delete('per_page');
    rest.set('page', String(current + 1));
    const next = current * perPage < all.length ? `${origin}${url.pathname}?${rest.toString()}` : null;

    return { data: items, links: { next } };
  };

  const server = await startServer((request, response) => {
    const url = new URL(request.url, origin);

    if (url.pathname.startsWith('/storage/')) {
      serveArchive(request, response, options.archive ?? Buffer.alloc(0), archiveRequests === 0 ? options.cutArchiveAt : undefined);
      archiveRequests += 1;
      return;
    }

    if (request.headers.authorization !== `Bearer ${token}`) {
      sendJson(response, 401, { message: 'Unauthenticated.', code: 'unauthenticated' });
      return;
    }

    const path = url.pathname.replace(/^\/api\/v1/, '');
    const siteMatch = /^\/sites\/([^/]+)(\/.*)?$/.exec(path);
    const siteOf = siteMatch ? SITES.find((candidate) => candidate.id === decodeURIComponent(siteMatch[1] as string)) : undefined;
    const rest = siteMatch?.[2] ?? '';
    const jobMatch = /^\/jobs\/([^/]+)(\/retry)?$/.exec(path);

    if (request.method === 'POST') {
      const key = request.headers['idempotency-key'];

      if (typeof key === 'string') {
        keys.push(key);
        const replay = replies.get(key);

        if (replay !== undefined) {
          sendJson(response, replay.status, replay.body, { 'Idempotent-Replayed': 'true' });
          return;
        }
      }

      const action = `${request.method} ${path}`;

      if (options.failFirstAction !== undefined && !failed.has(action) && !/download-url$/.test(path)) {
        failed.add(action);
        // The action is done, but its answer is lost: only the key can save the day.
        const reply = act();

        if (reply !== undefined && typeof key === 'string' && reply.status < 300) {
          replies.set(key, reply);
        }

        sendJson(response, options.failFirstAction, { message: 'Bad gateway.' });
        return;
      }

      const reply = act();

      if (reply === undefined) {
        sendJson(response, 404, { message: 'Not found.', code: 'not_found' });
        return;
      }

      if (typeof key === 'string' && reply.status < 300) {
        replies.set(key, reply);
      }

      sendJson(response, reply.status, reply.body);
      return;
    }

    function act(): { status: number; body: unknown } | undefined {
      const body = request.body === '' ? {} : (JSON.parse(request.body) as Record<string, unknown>);

      if (siteOf && rest === '/backups') {
        return { status: 202, body: { job: newJob(siteOf, { type: 'backup', type_label: 'Backup' }) } };
      }

      if (siteOf && rest === '/updates') {
        if (typeof body.backup_first !== 'boolean') {
          return {
            status: 422,
            body: { message: 'Say whether to take a full backup before these updates: send backup_first, true or false.', code: 'backup_choice_required' },
          };
        }

        const pending = options.updates?.[siteOf.id] ?? siteUpdates();

        if (body.all === true && pending.total === 0) {
          return { status: 422, body: { message: 'There is nothing to update on this site.', code: 'nothing_to_update' } };
        }

        const plugins = (body.plugins as { slug: string }[] | undefined) ?? [];
        const unknown = plugins.filter((plugin) => !pending.plugins.some((item) => item.slug === plugin.slug));

        if (unknown.length > 0) {
          return {
            status: 422,
            body: {
              message: `No update is pending for ${unknown[0]?.slug}.`,
              code: 'validation_failed',
              errors: Object.fromEntries(unknown.map((plugin, index) => [`plugins.${index}.slug`, [`No update is pending for ${plugin.slug}.`]])),
            },
          };
        }

        const backupJob = body.backup_first ? newJob(siteOf, { type: 'backup', type_label: 'Backup' }) : null;
        const update = newJob(siteOf, { type: 'update_all', type_label: 'Update', waiting_for_backup: backupJob !== null });

        return { status: 202, body: { job: update, backup_job: backupJob } };
      }

      const backupMatch = /^\/backups\/([^/]+)\/download-url$/.exec(rest);

      if (siteOf && backupMatch) {
        const known = (backups[siteOf.id] ?? []).some((candidate) => candidate.id === backupMatch[1]);

        if (!known) {
          return { status: 404, body: { message: 'Not found.', code: 'not_found' } };
        }

        const name = encodeURIComponent('attachment; filename="shop-2026-12-08-full.zip"');

        return {
          status: 200,
          body: {
            url: `${origin}/storage/bucket/backups/shop/archive.zip?X-Amz-Signature=abc&response-content-disposition=${name}`,
            expires_at: '2026-12-08T12:00:00Z',
            size_bytes: options.archive?.length ?? 0,
          },
        };
      }

      if (jobMatch?.[2] === '/retry') {
        const original = jobs.get(jobMatch[1] as string);
        const target = SITES.find((candidate) => candidate.id === original?.site_id);

        if (original === undefined || target === undefined) {
          return undefined;
        }

        if (original.status !== 'failed') {
          return { status: 422, body: { message: 'Only a failed job can be started again.', code: 'job_not_retryable' } };
        }

        return { status: 202, body: { job: newJob(target, { type: original.type, type_label: original.type_label }) } };
      }

      return undefined;
    }

    if (path === '/me') {
      sendJson(response, 200, ME);
    } else if (path === '/overview') {
      sendJson(response, 200, OVERVIEW);
    } else if (path === '/sites') {
      sendJson(response, 200, { data: SITES });
    } else if (siteMatch && siteOf === undefined) {
      sendJson(response, 404, { message: 'Not found.', code: 'not_found' });
    } else if (siteOf && rest === '/backups') {
      sendJson(response, 200, page(url, backups[siteOf.id] ?? [], 25));
    } else if (siteOf && rest === '/updates') {
      sendJson(response, 200, options.updates?.[siteOf.id] ?? siteUpdates());
    } else if (siteOf && rest === '/vulnerabilities') {
      sendJson(response, 200, page(url, siteOf.id === ATELIER.id ? [VULNERABILITY] : [], 50));
    } else if (path === '/vulnerabilities') {
      sendJson(response, 200, page(url, FLEET_VULNERABILITIES, 50));
    } else if (path === '/updates') {
      const plugin = url.searchParams.get('plugin');
      const theme = url.searchParams.get('theme');

      if (plugin !== null || theme !== null) {
        const rows = plugin === 'nordic-forms'
          ? [
              { site: SHOP, name: 'Nordic Forms', installed: '4.2.1', available: '4.3.0', has_update: true, active: true },
              { site: ATELIER, name: 'Nordic Forms', installed: '4.3.0', available: null, has_update: false, active: false },
            ]
          : [];
        sendJson(response, 200, { data: rows.map((row) => ({ ...row, site: { id: row.site.id, name: row.site.name, url: row.site.url } })) });
      } else {
        sendJson(response, 200, {
          data: [
            { site: { id: SHOP.id, name: SHOP.name, url: SHOP.url }, pending_updates: 3, busy: false },
            { site: { id: ATELIER.id, name: ATELIER.name, url: ATELIER.url }, pending_updates: 4, busy: true },
          ],
        });
      }
    } else if (path === '/jobs') {
      const site = url.searchParams.get('site');
      const status = url.searchParams.get('status');
      const type = url.searchParams.get('type');
      const all = order
        .map((id) => jobs.get(id) as Job)
        .filter((item) => (site === null || item.site_id === site) && (status === null || item.status === status) && (type === null || item.type === type));

      sendJson(response, 200, page(url, all, 25));
    } else if (jobMatch && jobMatch[2] === undefined) {
      const id = jobMatch[1] as string;
      const known = jobs.get(id);

      if (known === undefined) {
        sendJson(response, 404, { message: 'Not found.', code: 'not_found' });
        return;
      }

      const script = scripts.get(id);
      const next = script !== undefined && script.length > 0 ? (script.length > 1 ? script.shift() : script[0]) : known;
      jobs.set(id, next as Job);
      sendJson(response, 200, { data: next });
    } else {
      sendJson(response, 404, { message: 'Not found.', code: 'not_found' });
    }
  });

  origin = server.origin;

  return Object.assign(server, { jobs, keys });
}

/** An archive with Range support; `cutAt` ends the answer early, as a dropped connection would. */
function serveArchive(request: RecordedRequest, response: ServerResponse, archive: Buffer, cutAt: number | undefined): void {
  if (request.headers.authorization !== undefined) {
    response.writeHead(400);
    response.end('The storage must never receive the API token.');
    return;
  }

  const range = /^bytes=(\d+)-$/.exec(request.headers.range ?? '');
  const start = range ? Number(range[1]) : 0;

  if (start >= archive.length && range) {
    response.writeHead(416, { 'Content-Range': `bytes */${archive.length}` });
    response.end();
    return;
  }

  const body = archive.subarray(start);
  response.writeHead(range ? 206 : 200, {
    'Content-Type': 'application/zip',
    'Content-Length': String(body.length),
    ...(range ? { 'Content-Range': `bytes ${start}-${archive.length - 1}/${archive.length}` } : {}),
  });

  if (cutAt !== undefined && cutAt < body.length) {
    // Close the connection short of the announced length, as a dropped
    // connection would, but only once the client has had time to read what
    // was sent. When a fetch body stream errors, the chunks it holds unread
    // are dropped: on Node 24 the close often came first, nothing was kept,
    // there was nothing to resume, and the test failed now and then.
    response.write(body.subarray(0, cutAt), () => {
      setTimeout(() => response.socket?.end(), 250);
    });
    return;
  }

  response.end(body);
}

export function temporaryDirectory(prefix = 'constellawp-test-'): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

export interface CliResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

const BIN = fileURLToPath(new URL('../src/cli/bin.js', import.meta.url));

/** Runs the compiled CLI in a child process, with a clean environment and stdin as a pipe. */
export function runCli(args: string[], options: { env?: Record<string, string>; input?: string } = {}): Promise<CliResult> {
  const home = temporaryDirectory('constellawp-home-');

  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [BIN, ...args], {
      env: {
        PATH: process.env.PATH ?? '',
        HOME: home,
        XDG_CONFIG_HOME: join(home, '.config'),
        ...options.env,
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => (stdout += chunk));
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => (stderr += chunk));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
    child.stdin.end(options.input ?? '');
  });
}
