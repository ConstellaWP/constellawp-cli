import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { createServer, type IncomingHttpHeaders, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Backup, Me, Site } from '../src/api/types.js';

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
  organization: { id: 'o-1', name: 'Example Agency' },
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
  };
}

export function backup(id: string, createdAt: string): Backup {
  return {
    id,
    created_at: createdAt,
    size_bytes: 734_003_200,
    scope: 'full',
    parent_backup_id: null,
    expires_at: null,
    origin: 'policy',
    destination: { id: 'd-1', name: 'Backblaze EU', provider: 'b2' },
    destinations: [{ id: 'd-1', name: 'Backblaze EU', provider: 'b2' }],
    manifest: {
      format: 2,
      min_agent_version: '1.5.0',
      scope: 'full',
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

/**
 * A small imitation of the ConstellaWP API v1: one valid token, the three
 * sites above, backups paginated like Laravel does (`links.next` carries
 * `page` only, as an absolute URL).
 */
export async function startFakeApi(options: { backups?: Record<string, Backup[]>; token?: string } = {}): Promise<MockServer> {
  const backups = options.backups ?? {};
  const token = options.token ?? TOKEN;
  let origin = '';

  const server = await startServer((request, response) => {
    if (request.headers.authorization !== `Bearer ${token}`) {
      sendJson(response, 401, { message: 'Unauthenticated.' });
      return;
    }

    const url = new URL(request.url, origin);
    const match = /^\/api\/v1\/sites\/([^/]+)\/backups$/.exec(url.pathname);

    if (url.pathname === '/api/v1/me') {
      sendJson(response, 200, ME);
    } else if (url.pathname === '/api/v1/sites') {
      sendJson(response, 200, { data: SITES });
    } else if (match) {
      const siteId = decodeURIComponent(match[1] as string);

      if (!SITES.some((candidate) => candidate.id === siteId)) {
        sendJson(response, 404, { message: 'Not found.' });
        return;
      }

      const all = backups[siteId] ?? [];
      const perPage = Math.min(Math.max(Number(url.searchParams.get('per_page') ?? 25), 1), 100);
      const page = Math.max(Number(url.searchParams.get('page') ?? 1), 1);
      const items = all.slice((page - 1) * perPage, page * perPage);
      const next = page * perPage < all.length ? `${origin}${url.pathname}?page=${page + 1}` : null;

      sendJson(response, 200, { data: items, links: { next } });
    } else {
      sendJson(response, 404, { message: 'Not found.' });
    }
  });

  origin = server.origin;

  return server;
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
