import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { ApiClient, ApiError } from '../src/api/client.js';
import { ConfigurationError } from '../src/api/host.js';
import { backup, ME, sendJson, startFakeApi, startServer, TOKEN, type MockServer } from './helpers.js';

const USER_AGENT = 'ConstellaWP-CLI/0.0.0 (Node/22.12.0; test)';

function client(origin: string, extra: Partial<ConstructorParameters<typeof ApiClient>[0]> = {}): ApiClient {
  return new ApiClient({ token: TOKEN, apiUrl: origin, userAgent: USER_AGENT, ...extra });
}

async function rejection(promise: Promise<unknown>): Promise<ApiError> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof ApiError, `expected an ApiError, got ${String(error)}`);
    return error;
  }

  assert.fail('expected the request to fail');
}

describe('ApiClient', () => {
  it('derives its origin from the token and refuses a malformed token', () => {
    assert.equal(new ApiClient({ token: TOKEN, userAgent: USER_AGENT }).origin, 'https://ca.constellawp.com');
    assert.throws(() => new ApiClient({ token: 'nope', userAgent: USER_AGENT }), ConfigurationError);
  });

  describe('requests', () => {
    let server: MockServer;

    before(async () => {
      server = await startServer((_request, response) => sendJson(response, 200, ME));
    });

    after(() => server.close());

    it('sends the token, JSON, language and user agent headers', async () => {
      const me = await client(server.origin, { language: 'fr' }).me();
      const request = server.requests.at(-1);

      assert.deepEqual(me, ME);
      assert.equal(request?.url, '/api/v1/me');
      assert.equal(request?.headers.authorization, `Bearer ${TOKEN}`);
      assert.equal(request?.headers.accept, 'application/json');
      assert.equal(request?.headers['accept-language'], 'fr');
      assert.equal(request?.headers['user-agent'], USER_AGENT);
    });

    it('sends English by default', async () => {
      await client(server.origin).me();
      assert.equal(server.requests.at(-1)?.headers['accept-language'], 'en');
    });
  });

  describe('error mapping', () => {
    let server: MockServer;

    before(async () => {
      server = await startServer((request, response) => {
        switch (request.url) {
          case '/api/v1/busy':
            sendJson(response, 409, {
              message: 'An update, a backup or a restore is already in progress for this site.',
              code: 'site_busy',
              job: { id: 'job-1', type: 'backup' },
            });
            break;
          case '/api/v1/invalid':
            sendJson(response, 422, {
              message: 'The description is too long.',
              code: 'validation_failed',
              errors: { description: ['The description is too long.'] },
            });
            break;
          case '/api/v1/legacy':
            sendJson(response, 403, { success: false, error: 'Forbidden for members.' });
            break;
          case '/api/v1/html':
            response.writeHead(502, { 'Content-Type': 'text/html' });
            response.end('<html>Bad gateway</html>');
            break;
          case '/api/v1/not-json':
            response.writeHead(200, { 'Content-Type': 'text/html' });
            response.end('<html>Login</html>');
            break;
          case '/api/v1/empty':
            response.writeHead(204);
            response.end();
            break;
          case '/api/v1/redirect':
            response.writeHead(302, { Location: 'https://elsewhere.example/api/v1/me' });
            response.end();
            break;
          default:
            sendJson(response, 401, { message: 'Unauthenticated.' });
        }
      });
    });

    after(() => server.close());

    it('reads message, code and job', async () => {
      const error = await rejection(client(server.origin).request('GET', '/busy'));

      assert.equal(error.status, 409);
      assert.equal(error.code, 'site_busy');
      assert.equal(error.message, 'An update, a backup or a restore is already in progress for this site.');
      assert.deepEqual(error.job, { id: 'job-1', type: 'backup' });
    });

    it('keeps validation errors', async () => {
      const error = await rejection(client(server.origin).request('GET', '/invalid'));

      assert.equal(error.status, 422);
      assert.equal(error.code, 'validation_failed');
      assert.deepEqual(error.errors, { description: ['The description is too long.'] });
    });

    it('maps a 401 without code', async () => {
      const error = await rejection(client(server.origin).me());

      assert.equal(error.status, 401);
      assert.equal(error.code, undefined);
      assert.equal(error.message, 'Unauthenticated.');
    });

    it('falls back on "error", then on the status', async () => {
      assert.equal((await rejection(client(server.origin).request('GET', '/legacy'))).message, 'Forbidden for members.');

      const html = await rejection(client(server.origin).request('GET', '/html'));
      assert.equal(html.status, 502);
      assert.equal(html.message, 'HTTP 502');
    });

    it('refuses a successful answer that is not JSON', async () => {
      const error = await rejection(client(server.origin).request('GET', '/not-json'));

      assert.equal(error.status, 200);
      assert.equal(error.code, 'invalid_response');
    });

    it('returns undefined for an empty answer', async () => {
      assert.equal(await client(server.origin).request('GET', '/empty'), undefined);
    });

    it('never follows a redirect with the token', async () => {
      const error = await rejection(client(server.origin).request('GET', '/redirect'));

      assert.equal(error.status, 302);
      assert.equal(error.code, 'redirect');
      assert.match(error.message, /elsewhere\.example/);
    });

    it('times out after the configured delay', async () => {
      const silent = await startServer(() => {
        // Never answers.
      });

      try {
        const error = await rejection(client(silent.origin, { timeoutMs: 150 }).me());
        assert.equal(error.status, 0);
        assert.equal(error.code, 'timeout');
      } finally {
        await silent.close();
      }
    });

    it('reports a host it cannot reach', async () => {
      const closed = await startServer(() => undefined);
      const origin = closed.origin;
      await closed.close();

      const error = await rejection(client(origin).me());
      assert.equal(error.status, 0);
      assert.equal(error.code, 'network_error');
      assert.match(error.message, /Could not reach 127\.0\.0\.1/);
    });
  });

  describe('rate limit', () => {
    it('waits for Retry-After on a read, then retries', async () => {
      let calls = 0;
      const server = await startServer((_request, response) => {
        calls += 1;

        if (calls === 1) {
          sendJson(response, 429, { message: 'Too Many Attempts.' }, { 'Retry-After': '7' });
        } else {
          sendJson(response, 200, ME);
        }
      });
      const waits: number[] = [];

      try {
        const me = await client(server.origin, { sleep: async (ms) => void waits.push(ms) }).me();

        assert.deepEqual(me, ME);
        assert.deepEqual(waits, [7000]);
        assert.equal(calls, 2);
      } finally {
        await server.close();
      }
    });

    it('gives up after three retries and reports the wait', async () => {
      const server = await startServer((_request, response) =>
        sendJson(response, 429, { message: 'Too Many Attempts.' }, { 'Retry-After': '1' }),
      );
      const waits: number[] = [];

      try {
        const error = await rejection(client(server.origin, { sleep: async (ms) => void waits.push(ms) }).me());

        assert.equal(error.status, 429);
        assert.equal(error.retryAfterSeconds, 1);
        assert.deepEqual(waits, [1000, 1000, 1000]);
        assert.equal(server.requests.length, 4);
      } finally {
        await server.close();
      }
    });

    it('does not retry a write', async () => {
      const server = await startServer((_request, response) =>
        sendJson(response, 429, { message: 'Too Many Attempts.', code: 'action_quota_reached' }, { 'Retry-After': '1' }),
      );

      try {
        const error = await rejection(client(server.origin, { sleep: async () => undefined }).request('POST', '/sites/x/backups'));

        assert.equal(error.code, 'action_quota_reached');
        assert.equal(server.requests.length, 1);
      } finally {
        await server.close();
      }
    });

    it('does not wait for more than a minute', async () => {
      const server = await startServer((_request, response) =>
        sendJson(response, 429, { message: 'Too Many Attempts.' }, { 'Retry-After': '3600' }),
      );

      try {
        const error = await rejection(client(server.origin, { sleep: async () => assert.fail('should not wait') }).me());

        assert.equal(error.retryAfterSeconds, 3600);
        assert.equal(server.requests.length, 1);
      } finally {
        await server.close();
      }
    });
  });

  describe('pagination', () => {
    const siteId = '11111111-1111-4111-8111-111111111111';
    const many = Array.from({ length: 230 }, (_, index) =>
      backup(`b-${String(index).padStart(3, '0')}`, new Date(Date.UTC(2026, 10, 1) + index * 3_600_000).toISOString()),
    );

    it('follows links.next on the same origin and keeps per_page', async () => {
      const api = await startFakeApi({ backups: { [siteId]: many } });

      try {
        const backups = await client(api.origin).listBackups(siteId);

        assert.equal(backups.length, 230);
        assert.deepEqual(
          backups.map((item) => item.id),
          many.map((item) => item.id),
        );
        assert.deepEqual(
          api.requests.map((request) => request.url),
          [
            `/api/v1/sites/${siteId}/backups?per_page=100`,
            `/api/v1/sites/${siteId}/backups?page=2&per_page=100`,
            `/api/v1/sites/${siteId}/backups?page=3&per_page=100`,
          ],
        );
      } finally {
        await api.close();
      }
    });

    it('follows a relative next link', async () => {
      const server = await startServer((request, response) => {
        if (request.url.includes('page=2')) {
          sendJson(response, 200, { data: [2], links: { next: null } });
        } else {
          sendJson(response, 200, { data: [1], links: { next: '/api/v1/items?page=2' } });
        }
      });

      try {
        assert.deepEqual(await client(server.origin).paginate('/items'), [1, 2]);
      } finally {
        await server.close();
      }
    });

    it('never sends the token to another origin', async () => {
      const foreign = await startServer((_request, response) => sendJson(response, 200, { data: ['stolen'] }));
      // Same machine, different port: a different origin.
      const server = await startServer((_request, response) =>
        sendJson(response, 200, { data: [1], links: { next: `${foreign.origin}/api/v1/items?page=2` } }),
      );

      try {
        const error = await rejection(client(server.origin).paginate('/items'));

        assert.equal(error.code, 'foreign_link');
        assert.equal(foreign.requests.length, 0);
      } finally {
        await server.close();
        await foreign.close();
      }
    });

    it('builds every URL under /api/v1 of its own origin', () => {
      const api = client('https://ca.constellawp.com');

      assert.equal(api.url('/me').href, 'https://ca.constellawp.com/api/v1/me');
      assert.equal(api.url('/sites', { per_page: 5, page: undefined }).href, 'https://ca.constellawp.com/api/v1/sites?per_page=5');
      assert.equal(api.url('//evil.example/x').origin, 'https://ca.constellawp.com');
      assert.throws(() => api.url('me'), TypeError);
    });

    it('stops a list that loops', async () => {
      const server = await startServer((_request, response) =>
        sendJson(response, 200, { data: [1], links: { next: '/api/v1/items' } }),
      );

      try {
        const error = await rejection(client(server.origin).paginate('/items'));
        assert.equal(error.code, 'pagination_loop');
      } finally {
        await server.close();
      }
    });

    it('lists sites in one unpaginated call, as an object or an array', async () => {
      let shape: 'object' | 'array' = 'object';
      const server = await startServer((_request, response) =>
        sendJson(response, 200, shape === 'array' ? [{ id: 'a' }] : { data: [{ id: 'b' }], links: { next: '/api/v1/sites?page=2' } }),
      );

      try {
        assert.deepEqual(await client(server.origin).listSites(), [{ id: 'b' }]);
        shape = 'array';
        assert.deepEqual(await client(server.origin).listSites(), [{ id: 'a' }]);
        assert.deepEqual(
          server.requests.map((request) => request.url),
          ['/api/v1/sites', '/api/v1/sites'],
        );
      } finally {
        await server.close();
      }
    });
  });
});
