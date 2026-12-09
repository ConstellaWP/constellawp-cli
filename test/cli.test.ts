import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { ExitCode } from '../src/cli/errors.js';
import { VERSION } from '../src/cli/version.js';
import { backup, OTHER_TOKEN, runCli, SITES, startFakeApi, temporaryDirectory, TOKEN, type MockServer } from './helpers.js';

const POSIX = process.platform !== 'win32';

describe('command line', () => {
  let api: MockServer;
  let env: Record<string, string>;
  const shopId = SITES[0]?.id as string;
  const shopBackups = Array.from({ length: 30 }, (_, index) =>
    backup(`backup-${index}`, new Date(Date.UTC(2026, 11, 8) - index * 86_400_000).toISOString()),
  );

  before(async () => {
    api = await startFakeApi({ backups: { [shopId]: shopBackups } });
    env = { CONSTELLAWP_TOKEN: TOKEN, CONSTELLAWP_API_URL: api.origin };
  });

  after(() => api.close());

  describe('exit codes', () => {
    it('0 for help and version, on both command names', async () => {
      const help = await runCli(['--help']);
      assert.equal(help.code, ExitCode.Ok);
      assert.match(help.stdout, /Usage: constellawp/);

      assert.equal((await runCli(['--version'])).code, ExitCode.Ok);
      assert.equal((await runCli(['backups', 'list', '--help'])).code, ExitCode.Ok);
    });

    it('2 for an unknown command, an unknown option or a missing argument', async () => {
      const unknown = await runCli(['nope']);
      assert.equal(unknown.code, ExitCode.Usage);
      assert.match(unknown.stderr, /unknown command 'nope'/);
      assert.equal(unknown.stdout, '');

      assert.equal((await runCli(['sites', 'list', '--bogus'])).code, ExitCode.Usage);
      assert.equal((await runCli(['backups', 'list'], { env })).code, ExitCode.Usage);
      assert.equal((await runCli(['--profile', 'not valid', 'sites', 'list'])).code, ExitCode.Usage);
      assert.equal((await runCli([])).code, ExitCode.Usage);
    });

    it('2 when auth login has no terminal to ask and nothing on stdin', async () => {
      const result = await runCli(['auth', 'login'], { input: '' });

      assert.equal(result.code, ExitCode.Usage);
      assert.match(result.stderr, /not a terminal/);
      assert.match(result.stderr, /auth login < token\.txt/);
      assert.match(result.stderr, /CONSTELLAWP_TOKEN/);
    });

    it('5 when not logged in', async () => {
      const result = await runCli(['sites', 'list']);

      assert.equal(result.code, ExitCode.Unauthenticated);
      assert.match(result.stderr, /You are not logged in\./);
      assert.match(result.stderr, /constellawp auth login/);
    });

    it('5 when the token is refused, naming where it came from', async () => {
      const result = await runCli(['sites', 'list'], { env: { ...env, CONSTELLAWP_TOKEN: OTHER_TOKEN } });

      assert.equal(result.code, ExitCode.Unauthenticated);
      assert.match(result.stderr, /CONSTELLAWP_TOKEN was refused by 127\.0\.0\.1/);
      assert.equal(result.stdout, '');
    });

    it('1 for a malformed token or API address', async () => {
      const token = await runCli(['sites', 'list'], { env: { ...env, CONSTELLAWP_TOKEN: 'ghp_nope' } });
      assert.equal(token.code, ExitCode.Error);
      assert.match(token.stderr, /CONSTELLAWP_TOKEN: This does not look like a ConstellaWP API token/);

      const url = await runCli(['sites', 'list'], { env: { ...env, CONSTELLAWP_API_URL: 'http://dev.constellawp.com' } });
      assert.equal(url.code, ExitCode.Error);
      assert.match(url.stderr, /CONSTELLAWP_API_URL: .*must use https/);
    });

    it('7 for a site that matches nothing, 2 for one that matches several', async () => {
      const none = await runCli(['backups', 'list', 'nothing'], { env });
      assert.equal(none.code, ExitCode.NotFound);
      assert.match(none.stderr, /No site matches "nothing"/);

      const several = await runCli(['backups', 'list', 'example'], { env });
      assert.equal(several.code, ExitCode.Usage);
      assert.match(several.stderr, /matches 2 sites/);
    });
  });

  describe('reads', () => {
    it('sites list --json prints the API resources on stdout', async () => {
      const result = await runCli(['sites', 'list', '--json'], { env });

      assert.equal(result.code, ExitCode.Ok);
      assert.deepEqual(JSON.parse(result.stdout), SITES);
      assert.equal(result.stderr, '');
    });

    it('sites list prints a table without colour off a terminal', async () => {
      const result = await runCli(['sites', 'list'], { env });

      assert.equal(result.code, ExitCode.Ok);
      assert.match(result.stdout, /^NAME\s+ADDRESS\s+STATUS/);
      assert.match(result.stdout, /Example Shop\s+shop\.example\.com\s+active/);
      assert.doesNotMatch(result.stdout, /\u001b\[/);
    });

    it('backups list reads every page for a site named by its domain', async () => {
      const result = await runCli(['backups', 'list', 'shop.example.com', '--json'], { env });

      assert.equal(result.code, ExitCode.Ok);
      assert.deepEqual(
        JSON.parse(result.stdout).map((item: { id: string }) => item.id),
        shopBackups.map((item) => item.id),
      );

      const table = await runCli(['backups', 'ls', 'Shop'], { env });
      assert.equal(table.code, ExitCode.Ok);
      assert.equal(table.stdout.trim().split('\n').length, 31);
      assert.match(table.stdout, /full\s+700 MB\s+scheduled\s+Backblaze EU\s+never\s+backup-0/);
    });

    it('identifies itself in the User-Agent', async () => {
      await runCli(['sites', 'list', '--json'], { env });

      // The version is the package's own, whatever it is
      const version = VERSION.replaceAll('.', '\\.');
      assert.match(api.requests.at(-1)?.headers['user-agent'] ?? '', new RegExp(`^ConstellaWP-CLI/${version} \\(Node/\\d+\\.\\d+\\.\\d+; \\w+\\)$`));
      assert.notEqual(VERSION, '0.0.0-unknown');
    });
  });

  describe('auth', () => {
    it('login reads the token from stdin, checks it, and saves it with mode 0600', async () => {
      const config = temporaryDirectory();
      const login = await runCli(['auth', 'login', '--profile', 'work'], {
        env: { CONSTELLAWP_API_URL: api.origin, XDG_CONFIG_HOME: config },
        input: `${TOKEN}\n`,
      });

      assert.equal(login.code, ExitCode.Ok, login.stderr);
      assert.match(login.stderr, /Logged in to Example Agency as Alex Martin/);
      assert.equal(login.stdout, '');

      const path = join(config, 'constellawp', 'config.json');
      const saved = JSON.parse(readFileSync(path, 'utf8'));

      assert.equal(saved.profiles.work.token, TOKEN);
      assert.equal(saved.profiles.work.api_url, api.origin);
      assert.equal(saved.profiles.work.organization.name, 'Example Agency');

      if (POSIX) {
        assert.equal(statSync(path).mode & 0o777, 0o600);
      }

      const sites = await runCli(['--profile', 'work', 'sites', 'list', '--json'], { env: { XDG_CONFIG_HOME: config } });
      assert.equal(sites.code, ExitCode.Ok, sites.stderr);
      assert.equal(JSON.parse(sites.stdout).length, SITES.length);

      const status = await runCli(['auth', 'status', '--json', '--profile', 'work'], { env: { XDG_CONFIG_HOME: config } });
      assert.equal(status.code, ExitCode.Ok, status.stderr);
      const parsed = JSON.parse(status.stdout);
      assert.equal(parsed.source, 'config');
      assert.equal(parsed.profile, 'work');
      assert.equal(parsed.host, api.origin);
      assert.equal(parsed.token, '1|cwp_…2d3c');
      assert.equal(parsed.me.user.email, 'alex@example.com');
      assert.doesNotMatch(status.stdout, new RegExp(TOKEN.slice(10, 30)));

      const defaultProfile = await runCli(['sites', 'list'], { env: { XDG_CONFIG_HOME: config } });
      assert.equal(defaultProfile.code, ExitCode.Unauthenticated);

      const logout = await runCli(['auth', 'logout', '--profile', 'work'], { env: { XDG_CONFIG_HOME: config } });
      assert.equal(logout.code, ExitCode.Ok);
      assert.match(logout.stderr, /keeps working until you revoke it/);
      assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')).profiles, {});

      const again = await runCli(['auth', 'logout', '--profile', 'work'], { env: { XDG_CONFIG_HOME: config } });
      assert.equal(again.code, ExitCode.Ok);
      assert.match(again.stderr, /No saved token/);
    });

    it('login refuses a token the API rejects, and saves nothing', async () => {
      const config = temporaryDirectory();
      const result = await runCli(['auth', 'login'], {
        env: { CONSTELLAWP_API_URL: api.origin, XDG_CONFIG_HOME: config },
        input: OTHER_TOKEN,
      });

      assert.equal(result.code, ExitCode.Unauthenticated);
      assert.match(result.stderr, /refused this token/);
      assert.throws(() => statSync(join(config, 'constellawp', 'config.json')));
    });

    it('status says when CONSTELLAWP_TOKEN is the token in use', async () => {
      const result = await runCli(['auth', 'status'], { env });

      assert.equal(result.code, ExitCode.Ok);
      assert.match(result.stdout, /Logged in to Example Agency on 127\.0\.0\.1:\d+/);
      assert.match(result.stdout, /from CONSTELLAWP_TOKEN/);
    });
  });
});
