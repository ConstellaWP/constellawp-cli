import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { attentionCommands } from '../src/cli/commands/status.js';
import { ExitCode } from '../src/cli/errors.js';
import { ATELIER, BLOG, job, OVERVIEW, runCli, SHOP, siteUpdates, startFakeApi, TOKEN, VULNERABILITY, type FakeApi } from './helpers.js';

describe('reads (C.2)', () => {
  let api: FakeApi;
  let env: Record<string, string>;
  const jobs = Array.from({ length: 30 }, (_, index) =>
    job(`bbbbbbbb-0000-4000-8000-${String(index).padStart(12, '0')}`, index % 2 === 0 ? SHOP : BLOG, {
      status: index % 3 === 0 ? 'failed' : 'success',
      error: index % 3 === 0 ? 'Could not reach the site' : null,
      poll_after_seconds: null,
      duration: '1 min 2 s',
    }),
  );

  before(async () => {
    api = await startFakeApi({
      jobs,
      updates: { [SHOP.id]: siteUpdates({ last_full_backup_at: '2026-12-08T09:00:00Z' }), [BLOG.id]: siteUpdates({ core: null, plugins: [], themes: [], translations: 0, total: 0 }) },
    });
    env = { CONSTELLAWP_TOKEN: TOKEN, CONSTELLAWP_API_URL: api.origin };
  });

  after(() => api.close());

  describe('status', () => {
    it('prints the overview as the API returns it with --json', async () => {
      const result = await runCli(['status', '--json'], { env });

      assert.equal(result.code, ExitCode.Ok, result.stderr);
      assert.deepEqual(JSON.parse(result.stdout), OVERVIEW);
    });

    it('sums the fleet up in a few lines', async () => {
      const result = await runCli(['status'], { env });

      assert.equal(result.code, ExitCode.Ok, result.stderr);
      assert.match(result.stdout, /Sites\s+3 \(2 online, 1 disconnected\)/);
      assert.match(result.stdout, /Updates\s+7 updates pending on 2 sites/);
      assert.match(result.stdout, /Agent\s+an update is available on 1 site/);
      assert.match(result.stdout, /Vulnerabilities\s+1 critical, 2 medium \(open\)/);
      assert.match(result.stdout, /Jobs\s+1 running, 2 failed in the last 24 hours/);
      assert.match(result.stdout, /4 things need attention\. See them with: constellawp sites list, constellawp jobs list --status failed, constellawp vulnerabilities$/m);
    });

    it('points only at what the count is made of', () => {
      const none = { critical: 0, high: 0, medium: 3, low: 0, none: 0, unrated: 0 };

      assert.deepEqual(attentionCommands({ ...OVERVIEW, sites: { ...OVERVIEW.sites, disconnected: 0 }, jobs: { running: 0, failed_last_24h: 0 }, attention: 1 }, 'cswp'), [
        'cswp vulnerabilities',
      ]);
      assert.deepEqual(
        attentionCommands({ ...OVERVIEW, sites: { ...OVERVIEW.sites, offline: 1, disconnected: 0 }, vulnerabilities: none, jobs: { running: 0, failed_last_24h: 0 } }, 'cswp'),
        ['cswp sites list'],
      );
      assert.deepEqual(attentionCommands({ ...OVERVIEW, sites: { ...OVERVIEW.sites, disconnected: 0 }, vulnerabilities: null }, 'cswp'), [
        'cswp jobs list --status failed',
      ]);
    });
  });

  describe('updates list', () => {
    it('lists what waits on one site, with what blocks it', async () => {
      const result = await runCli(['updates', 'list', 'shop.example.com'], { env });

      assert.equal(result.code, ExitCode.Ok, result.stderr);
      assert.match(result.stdout, /^TYPE\s+NAME\s+SLUG\s+INSTALLED\s+AVAILABLE\s+NOTE/);
      assert.match(result.stdout, /core\s+WordPress\s+wordpress\s+6\.9\.1\s+6\.9\.2/);
      assert.match(result.stdout, /plugin\s+Aurora Gallery\s+aurora-gallery\s+2\.8\.0\s+2\.9\.2\s+Requires PHP 8\.4; inactive/);
      assert.match(result.stdout, /theme\s+Aube\s+aube/);
      assert.match(result.stdout, /4 translation updates pending\./);
      assert.match(result.stderr, /last full backup/);
    });

    it('says when a site is up to date', async () => {
      const result = await runCli(['updates', 'list', 'blog.example.com'], { env });

      assert.equal(result.code, ExitCode.Ok, result.stderr);
      assert.equal(result.stdout, '');
      assert.match(result.stderr, /Nothing to update on Example Blog/);
    });

    it('lists the sites with updates waiting, without <site>', async () => {
      const result = await runCli(['updates', 'list'], { env });

      assert.equal(result.code, ExitCode.Ok, result.stderr);
      assert.match(result.stdout, /Example Shop\s+shop\.example\.com\s+3/);
      assert.match(result.stdout, /Atelier Nord\s+atelier-nord\.example\s+4\s+yes/);
    });

    it('finds where a plugin is installed across the fleet', async () => {
      const result = await runCli(['updates', 'list', '--plugin', 'nordic-forms', '--json'], { env });

      assert.equal(result.code, ExitCode.Ok, result.stderr);
      assert.deepEqual(
        JSON.parse(result.stdout).map((row: { site: { name: string }; has_update: boolean }) => [row.site.name, row.has_update]),
        [
          ['Example Shop', true],
          ['Atelier Nord', false],
        ],
      );
      assert.match(api.requests.at(-1)?.url ?? '', /\/api\/v1\/updates\?plugin=nordic-forms$/);

      const table = await runCli(['updates', 'list', '--plugin', 'nordic-forms'], { env });
      assert.match(table.stdout, /Atelier Nord\s+atelier-nord\.example\s+4\.3\.0\s+up to date\s+no/);
    });

    it('refuses --plugin with <site>, or with --theme', async () => {
      const withSite = await runCli(['updates', 'list', 'shop', '--plugin', 'x'], { env });
      assert.equal(withSite.code, ExitCode.Usage);
      assert.match(withSite.stderr, /leave out <site>/);

      assert.equal((await runCli(['updates', 'list', '--plugin', 'x', '--theme', 'y'], { env })).code, ExitCode.Usage);
    });
  });

  describe('jobs', () => {
    it('lists the latest jobs, 20 by default, reading only what it needs', async () => {
      const before = api.requests.length;
      const result = await runCli(['jobs', 'list', '--json'], { env });

      assert.equal(result.code, ExitCode.Ok, result.stderr);
      assert.equal(JSON.parse(result.stdout).length, 20);
      assert.match(api.requests.at(-1)?.url ?? '', /^\/api\/v1\/jobs\?per_page=20$/);
      assert.equal(api.requests.length - before, 1);
    });

    it('follows pages up to --limit, with the filters on every page', async () => {
      const result = await runCli(['jobs', 'list', '--site', 'shop.example.com', '--status', 'success', '--limit', '7', '--json'], { env });
      const listed = JSON.parse(result.stdout) as { site_id: string; status: string }[];

      assert.equal(result.code, ExitCode.Ok, result.stderr);
      assert.equal(listed.length, 7);
      assert.ok(listed.every((item) => item.site_id === SHOP.id && item.status === 'success'));
      assert.match(api.requests.at(-1)?.url ?? '', /site=11111111-1111-4111-8111-111111111111/);

      const many = await runCli(['jobs', 'list', '--limit', '1000', '--json'], { env });
      assert.equal(JSON.parse(many.stdout).length, 30);
    });

    it('prints a table with the error of a failed job', async () => {
      const result = await runCli(['jobs', 'list', '--status', 'failed'], { env });

      assert.equal(result.code, ExitCode.Ok, result.stderr);
      assert.match(result.stdout, /^CREATED\s+SITE\s+TYPE\s+STATUS\s+RESULT\s+ID/);
      assert.match(result.stdout, /Example Shop\s+Backup\s+failed\s+Could not reach the site · 1 min 2 s\s+bbbbbbbb-/);
    });

    it('refuses a bad --status, --limit or job ID', async () => {
      assert.equal((await runCli(['jobs', 'list', '--status', 'done'], { env })).code, ExitCode.Usage);
      assert.equal((await runCli(['jobs', 'list', '--limit', '0'], { env })).code, ExitCode.Usage);

      const id = await runCli(['jobs', 'show', 'nope'], { env });
      assert.equal(id.code, ExitCode.Usage);
      assert.match(id.stderr, /"nope" is not a job ID/);
    });

    it('shows one job, and 7 for one that is not there', async () => {
      const shown = await runCli(['jobs', 'show', jobs[0]?.id as string], { env });

      assert.equal(shown.code, ExitCode.Ok, shown.stderr);
      assert.match(shown.stdout, /Status\s+failed/);
      assert.match(shown.stdout, /Error\s+Could not reach the site/);
      assert.match(shown.stdout, /Started by\s+the API, token "CLI"/);

      const json = await runCli(['jobs', 'show', jobs[1]?.id as string, '--json'], { env });
      assert.equal(JSON.parse(json.stdout).id, jobs[1]?.id);

      const missing = await runCli(['jobs', 'show', '99999999-9999-4999-8999-999999999999'], { env });
      assert.equal(missing.code, ExitCode.NotFound);
      assert.match(missing.stderr, /No job 99999999-/);
    });
  });

  describe('vulnerabilities', () => {
    it('lists each vulnerability once, with its sites, and the notices of its sources once at the end', async () => {
      const result = await runCli(['vulnerabilities'], { env });

      assert.equal(result.code, ExitCode.Ok, result.stderr);
      const blocks = result.stdout.trimEnd().split('\n\n');
      assert.equal(blocks.length, 3, result.stdout);

      const [aurora, aube, notices] = blocks as [string, string, string];
      assert.deepEqual(aurora.split('\n').map((line) => line.replace(/open since .*$/, 'open since …')), [
        'MEDIUM 6.4  Aurora Gallery <= 2.9.1 - Stored Cross-Site Scripting',
        '  CVE-2026-0001  https://www.wordfence.com/threat-intel/vulnerabilities/id/example',
        '  Atelier Nord: plugin Aurora Gallery 2.8.0 (aurora-gallery), open since …',
        `  ${SHOP.name}: plugin Aurora Gallery 2.9.0 (aurora-gallery), open since …`,
      ]);
      assert.match(aube, /^LOW 4\.3\s+Aube <= 1\.4\.0 - Missing Authorization\n {2}https:\/\/www\.wordfence\.com\/threat-intel\/vulnerabilities\/id\/aube\n {2}Atelier Nord: theme Aube 1\.4\.0 \(aube\), open since/);
      assert.deepEqual(notices.split('\n'), [
        'Copyright 2026 Defiant Inc. License: Defiant licence (https://example.com/licence)',
        'Copyright MITRE.',
      ]);
      assert.match(api.requests.at(-1)?.url ?? '', /^\/api\/v1\/vulnerabilities\?status=open&per_page=100$/);
    });

    it('keeps the notices in --json, and reads one site with "list <site>" or the vulns alias', async () => {
      const json = await runCli(['vulnerabilities', 'list', 'atelier', '--json'], { env });

      assert.equal(json.code, ExitCode.Ok, json.stderr);
      assert.deepEqual(JSON.parse(json.stdout), [VULNERABILITY]);
      assert.match(api.requests.at(-1)?.url ?? '', new RegExp(`/sites/${ATELIER.id}/vulnerabilities`));

      const alias = await runCli(['vulns', 'shop.example.com', '--severity', 'critical'], { env });
      assert.equal(alias.code, ExitCode.Ok, alias.stderr);
      assert.match(alias.stderr, /No open vulnerability on Example Shop/);
      assert.match(api.requests.at(-1)?.url ?? '', /severity=critical/);
    });
  });
});
