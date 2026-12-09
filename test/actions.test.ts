import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { ApiClient, ApiError } from '../src/api/client.js';
import { backupQuestion, selection, slugs } from '../src/cli/commands/updates.js';
import { API_ERROR_EXIT_CODES, ExitCode, exitCodeForApiError } from '../src/cli/errors.js';
import { parseDuration } from '../src/cli/format.js';
import { ATELIER, BLOG, job, runCli, SHOP, siteUpdates, startFakeApi, TOKEN, type FakeApi } from './helpers.js';

const KEY = /^cli-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function posts(api: FakeApi): { url: string; body: Record<string, unknown>; key: string | undefined }[] {
  return api.requests
    .filter((request) => request.method === 'POST')
    .map((request) => ({
      url: request.url,
      body: request.body === '' ? {} : (JSON.parse(request.body) as Record<string, unknown>),
      key: request.headers['idempotency-key'] as string | undefined,
    }));
}

describe('actions (C.3)', () => {
  let api: FakeApi;
  let env: Record<string, string>;
  const failedJob = job('cccccccc-0000-4000-8000-000000000001', SHOP, { status: 'failed', error: 'Timed out', poll_after_seconds: null });
  const doneJob = job('cccccccc-0000-4000-8000-000000000002', SHOP, { status: 'success', poll_after_seconds: null });

  before(async () => {
    api = await startFakeApi({
      jobs: [failedJob, doneJob],
      updates: { [BLOG.id]: siteUpdates({ core: null, plugins: [], themes: [], translations: 0, total: 0 }) },
    });
    env = { CONSTELLAWP_TOKEN: TOKEN, CONSTELLAWP_API_URL: api.origin };
  });

  after(() => api.close());

  describe('backups create', () => {
    it('queues a backup with an Idempotency-Key, and says how to follow it', async () => {
      const result = await runCli(['backups', 'create', 'shop.example.com', '--description', 'Before release 4.2'], { env });
      const sent = posts(api).at(-1);

      assert.equal(result.code, ExitCode.Ok, result.stderr);
      assert.equal(sent?.url, `/api/v1/sites/${SHOP.id}/backups`);
      assert.deepEqual(sent?.body, { description: 'Before release 4.2' });
      assert.match(sent?.key ?? '', KEY);
      assert.match(result.stderr, /Backup of Example Shop \(shop\.example\.com\) queued \(job aaaaaaaa-/);
      assert.match(result.stderr, /jobs watch aaaaaaaa-/);
      assert.equal(result.stdout, '');
    });

    it('--wait follows the job to its end: 0 when it succeeds', async () => {
      const result = await runCli(['backups', 'create', 'shop.example.com', '--wait', '--json'], { env });

      assert.equal(result.code, ExitCode.Ok, result.stderr);
      assert.match(result.stderr, /Backup of Example Shop: running, 50%, Working/);
      assert.match(result.stderr, /Backup of Example Shop succeeded in 3 min 12 s\./);
      assert.equal(JSON.parse(result.stdout).job.status, 'success');
    });

    it('--wait exits 3 when the backup fails, with the reason', async () => {
      const result = await runCli(['backups', 'create', 'blog.example.com', '--wait'], { env });

      assert.equal(result.code, ExitCode.JobFailed);
      assert.match(result.stderr, /Backup of Example Blog failed in 3 min 12 s: Could not reach the site/);
      assert.match(result.stderr, /Details: https:\/\/ca\.constellawp\.com\/jobs\//);
      assert.doesNotMatch(result.stderr, /Error:/);
    });

    it('refuses --timeout without --wait, and a description that is too long', async () => {
      assert.equal((await runCli(['backups', 'create', 'shop', '--timeout', '5m'], { env })).code, ExitCode.Usage);
      assert.equal((await runCli(['backups', 'create', 'shop', '--description', 'x'.repeat(256)], { env })).code, ExitCode.Usage);
    });
  });

  describe('updates run', () => {
    it('in a script, requires --backup or --no-backup, and sends nothing without it', async () => {
      const before = api.requests.length;
      const result = await runCli(['updates', 'run', 'shop.example.com', '--all'], { env });

      assert.equal(result.code, ExitCode.Usage);
      assert.match(result.stderr, /add --backup or --no-backup/);
      assert.match(result.stderr, /never makes it for you/);
      assert.equal(api.requests.length, before);
    });

    it('needs something to update, and --all alone', async () => {
      assert.equal((await runCli(['updates', 'run', 'shop', '--no-backup'], { env })).code, ExitCode.Usage);

      const both = await runCli(['updates', 'run', 'shop', '--all', '--plugin', 'x', '--no-backup'], { env });
      assert.equal(both.code, ExitCode.Usage);
      assert.match(both.stderr, /not both/);
    });

    it('--no-backup sends backup_first false and the plugins named', async () => {
      const result = await runCli(['updates', 'run', 'shop.example.com', '--plugin', 'nordic-forms,aurora-gallery', '--core', '--no-backup'], { env });
      const sent = posts(api).at(-1);

      assert.equal(result.code, ExitCode.Ok, result.stderr);
      assert.deepEqual(sent?.body, {
        core: true,
        plugins: [{ slug: 'nordic-forms' }, { slug: 'aurora-gallery' }],
        backup_first: false,
      });
      assert.match(sent?.key ?? '', KEY);
      assert.match(result.stderr, /without a backup first/);
    });

    it('--backup --wait follows the backup, then the update: 4 when it finishes with errors', async () => {
      const result = await runCli(['updates', 'run', 'atelier', '--all', '--backup', '--wait', '--json'], { env });
      const sent = posts(api).at(-1);
      const printed = JSON.parse(result.stdout) as { job: { status: string }; backup_job: { status: string } };

      assert.equal(result.code, ExitCode.JobFinishedWithErrors, result.stderr);
      assert.deepEqual(sent?.body, { all: true, backup_first: true });
      assert.match(result.stderr, /after a full backup/);
      assert.match(result.stderr, /Backup of Atelier Nord before the update finished with errors/);
      assert.match(result.stderr, /Update of Atelier Nord finished with errors in 3 min 12 s: 1 updated, 1 failed\./);
      assert.match(result.stderr, /aurora-gallery: Requires PHP 8\.4/);
      assert.equal(printed.job.status, 'warning');
      assert.equal(printed.backup_job.status, 'warning');
    });

    it('exits 0 when there is nothing to update', async () => {
      const result = await runCli(['updates', 'run', 'blog.example.com', '--all', '--no-backup', '--json'], { env });

      assert.equal(result.code, ExitCode.Ok, result.stderr);
      assert.match(result.stderr, /Nothing to update on Example Blog/);
      assert.deepEqual(JSON.parse(result.stdout), { job: null, backup_job: null });
    });

    it('exits 2 with each field when the API refuses values, without repeating a lone one', async () => {
      const one = await runCli(['updates', 'run', 'shop.example.com', '--plugin', 'not-installed', '--no-backup'], { env });

      assert.equal(one.code, ExitCode.Usage);
      assert.match(one.stderr, /No update is pending for not-installed\. \(HTTP 422, validation_failed\)/);
      assert.doesNotMatch(one.stderr, /plugins\.0\.slug/);

      const two = await runCli(['updates', 'run', 'shop.example.com', '--plugin', 'not-installed,missing-too', '--no-backup'], { env });

      assert.equal(two.code, ExitCode.Usage);
      assert.match(two.stderr, /plugins\.0\.slug: No update is pending for not-installed\./);
      assert.match(two.stderr, /plugins\.1\.slug: No update is pending for missing-too\./);
    });
  });

  describe('jobs watch and retry', () => {
    it('watch on a finished job says how it ended, with its exit code', async () => {
      const failed = await runCli(['jobs', 'watch', failedJob.id], { env });
      assert.equal(failed.code, ExitCode.JobFailed);
      assert.match(failed.stderr, /Backup of Example Shop failed: Timed out/);

      const done = await runCli(['jobs', 'watch', doneJob.id, '--json'], { env });
      assert.equal(done.code, ExitCode.Ok, done.stderr);
      assert.equal(JSON.parse(done.stdout).id, doneJob.id);
    });

    it('retry starts a failed job again, and --wait follows the new one', async () => {
      const result = await runCli(['jobs', 'retry', failedJob.id, '--wait'], { env });
      const sent = posts(api).at(-1);

      assert.equal(result.code, ExitCode.Ok, result.stderr);
      assert.equal(sent?.url, `/api/v1/jobs/${failedJob.id}/retry`);
      assert.match(sent?.key ?? '', KEY);
      assert.match(result.stderr, /Backup of Example Shop started again \(job aaaaaaaa-/);
      assert.match(result.stderr, /succeeded/);
    });

    it('retry of a job that did not fail exits 9', async () => {
      const result = await runCli(['jobs', 'retry', doneJob.id], { env });

      assert.equal(result.code, ExitCode.Refused);
      assert.match(result.stderr, /Only a failed job can be started again\. \(HTTP 422, job_not_retryable\)/);
    });

    it('retry of an unknown job exits 7', async () => {
      const result = await runCli(['jobs', 'retry', '99999999-9999-4999-8999-999999999999'], { env });

      assert.equal(result.code, ExitCode.NotFound);
      assert.match(result.stderr, /No job 99999999-/);
    });
  });

  describe('timeouts and lost answers', () => {
    let slow: FakeApi;

    before(async () => {
      slow = await startFakeApi({ outcomes: { [SHOP.id]: 'never' }, failFirstAction: 502 });
    });

    after(() => slow.close());

    it('sends an action again with the same key when its answer is lost, and it runs once', async () => {
      const result = await runCli(['backups', 'create', 'shop.example.com'], {
        env: { CONSTELLAWP_TOKEN: TOKEN, CONSTELLAWP_API_URL: slow.origin },
      });
      const sent = posts(slow);

      assert.equal(result.code, ExitCode.Ok, result.stderr);
      assert.equal(sent.length, 2);
      assert.equal(sent[0]?.key, sent[1]?.key);
      assert.equal([...slow.jobs.values()].filter((item) => item.type === 'backup').length, 1);
    });

    it('--timeout stops following with 124, and the job goes on', async () => {
      const started = Date.now();
      const result = await runCli(['backups', 'create', 'shop.example.com', '--wait', '--timeout', '2s'], {
        env: { CONSTELLAWP_TOKEN: TOKEN, CONSTELLAWP_API_URL: slow.origin },
      });

      assert.equal(result.code, ExitCode.Timeout, result.stderr);
      assert.match(result.stderr, /is still running after 2 s\. The job goes on in ConstellaWP\./);
      assert.match(result.stderr, /jobs watch aaaaaaaa-/);
      assert.ok(Date.now() - started < 10_000);
    });
  });
});

describe('error codes and exit codes', () => {
  it('maps every documented API error code', () => {
    const expected: Record<string, number> = {
      unauthenticated: 5,
      token_expired: 5,
      missing_ability: 6,
      forbidden_role: 6,
      email_unverified: 6,
      plan_required: 6,
      actions_disabled: 6,
      not_found: 7,
      site_busy: 8,
      idempotency_in_progress: 8,
      rate_limited: 8,
      action_quota_reached: 8,
      no_backup_destination: 9,
      site_read_only: 9,
      agent_too_old: 9,
      core_managed_by_host: 9,
      nothing_to_update: 9,
      site_inactive: 9,
      site_unreachable: 9,
      site_disconnected: 9,
      job_not_retryable: 9,
      backup_expired: 9,
      backup_unavailable: 9,
      dispatch_failed: 9,
      validation_failed: 2,
      backup_choice_required: 2,
      idempotency_key_reused: 1,
    };

    for (const [code, exit] of Object.entries(expected)) {
      assert.equal(exitCodeForApiError(400, code), exit, code);
      assert.equal(API_ERROR_EXIT_CODES[code], exit, code);
    }
  });

  it('falls back on the HTTP status for a code it does not know', () => {
    assert.equal(exitCodeForApiError(401, undefined), ExitCode.Unauthenticated);
    assert.equal(exitCodeForApiError(403, 'something_new'), ExitCode.Forbidden);
    assert.equal(exitCodeForApiError(404, undefined), ExitCode.NotFound);
    assert.equal(exitCodeForApiError(409, 'conflict'), ExitCode.Refused);
    assert.equal(exitCodeForApiError(422, 'new_refusal'), ExitCode.Refused);
    assert.equal(exitCodeForApiError(429, undefined), ExitCode.TryLater);
    assert.equal(exitCodeForApiError(500, undefined), ExitCode.Error);
    assert.equal(exitCodeForApiError(0, 'network_error'), ExitCode.Error);
  });
});

describe('the backup question', () => {
  const now = new Date('2026-12-08T12:00:00Z');

  it('defaults to yes, citing the last full backup', () => {
    const ask = backupQuestion('2026-12-05T12:00:00Z', true, now);

    assert.equal(ask.question, 'Last full backup: 3 days ago. Take a backup first?');
    assert.equal(ask.defaultYes, true);
    assert.equal(ask.answerMeansBackup, true);
  });

  it('defaults to no when the last full backup is less than an hour old', () => {
    const ask = backupQuestion('2026-12-08T11:48:00Z', true, now);

    assert.equal(ask.question, 'Last full backup: 12 minutes ago. Take a backup first?');
    assert.equal(ask.defaultYes, false);
    assert.equal(backupQuestion('2026-12-08T11:00:00Z', true, now).defaultYes, true);
  });

  it('defaults to yes when there is no full backup', () => {
    const ask = backupQuestion(null, true, now);

    assert.equal(ask.question, 'No full backup of this site yet. Take one first?');
    assert.equal(ask.defaultYes, true);
  });

  it('without storage, asks whether to go on without a backup, no by default', () => {
    const ask = backupQuestion('2026-12-05T12:00:00Z', false, now);

    assert.equal(ask.question, 'Update without a backup?');
    assert.equal(ask.defaultYes, false);
    assert.equal(ask.answerMeansBackup, false);
    assert.match(ask.warning ?? '', /no backup storage/);
  });
});

describe('update selection', () => {
  it('splits commas, drops blanks and repeats', () => {
    assert.deepEqual(slugs(['a,b', ' c ', 'a', '']), ['a', 'b', 'c']);
  });

  it('builds the body', () => {
    assert.deepEqual(selection({ profile: 'default', all: true }), { all: true });
    assert.deepEqual(selection({ profile: 'default', theme: ['aube'], translations: true }), { translations: true, themes: [{ slug: 'aube' }] });
  });
});

describe('durations', () => {
  it('reads seconds, minutes and hours', () => {
    assert.equal(parseDuration('90'), 90);
    assert.equal(parseDuration('90s'), 90);
    assert.equal(parseDuration('30m'), 1800);
    assert.equal(parseDuration('1h30m'), 5400);
    assert.throws(() => parseDuration('soon'), /not a duration/);
    assert.throws(() => parseDuration(''), /not a duration/);
  });
});

describe('ApiClient actions', () => {
  it('does not retry a refusal, even with a key', async () => {
    let calls = 0;
    const client = new ApiClient({
      token: TOKEN,
      apiUrl: 'http://127.0.0.1:9',
      userAgent: 'test',
      sleep: async () => undefined,
      fetch: async () => {
        calls += 1;
        return new Response(JSON.stringify({ message: 'Busy.', code: 'site_busy', job: { id: 'j-1' } }), { status: 409 });
      },
    });

    await assert.rejects(client.createBackup(ATELIER.id, {}, { idempotencyKey: 'k' }), (error: unknown) => error instanceof ApiError && error.code === 'site_busy');
    assert.equal(calls, 1);
  });

  it('does not retry an action sent without a key', async () => {
    let calls = 0;
    const client = new ApiClient({
      token: TOKEN,
      apiUrl: 'http://127.0.0.1:9',
      userAgent: 'test',
      sleep: async () => undefined,
      fetch: async () => {
        calls += 1;
        return new Response('', { status: 503 });
      },
    });

    await assert.rejects(client.createBackup(ATELIER.id));
    assert.equal(calls, 1);
  });

  it('retries a lost answer twice at most, with the same key', async () => {
    const keys: (string | null)[] = [];
    const client = new ApiClient({
      token: TOKEN,
      apiUrl: 'http://127.0.0.1:9',
      userAgent: 'test',
      sleep: async () => undefined,
      fetch: async (_url, init) => {
        keys.push(new Headers(init?.headers).get('idempotency-key'));
        throw new TypeError('fetch failed', { cause: { code: 'ECONNRESET' } });
      },
    });

    await assert.rejects(client.retryJob('j-1', { idempotencyKey: 'same' }), (error: unknown) => error instanceof ApiError && error.code === 'network_error');
    assert.deepEqual(keys, ['same', 'same', 'same']);
  });
});
