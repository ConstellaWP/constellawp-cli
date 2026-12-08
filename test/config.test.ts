import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { ConfigStore, configDirectory, validateProfileName } from '../src/cli/config.js';
import { CliError, ExitCode } from '../src/cli/errors.js';
import { temporaryDirectory, TOKEN } from './helpers.js';

const POSIX = process.platform !== 'win32';

describe('config file', () => {
  it('lives under XDG_CONFIG_HOME, or ~/.config', () => {
    assert.equal(configDirectory({ XDG_CONFIG_HOME: '/srv/config' }), join('/srv/config', 'constellawp'));
    assert.equal(configDirectory({}), join(homedir(), '.config', 'constellawp'));
    // The XDG specification says to ignore a relative path.
    assert.equal(configDirectory({ XDG_CONFIG_HOME: 'relative' }), join(homedir(), '.config', 'constellawp'));
  });

  it('is written with mode 0600 in a directory with mode 0700', { skip: !POSIX }, () => {
    const root = temporaryDirectory();
    const store = ConfigStore.forEnvironment({ XDG_CONFIG_HOME: root });

    store.setProfile('default', { token: TOKEN });

    assert.equal(store.path, join(root, 'constellawp', 'config.json'));
    assert.equal(statSync(store.path).mode & 0o777, 0o600);
    assert.equal(statSync(join(root, 'constellawp')).mode & 0o777, 0o700);
    assert.equal(store.permissionWarning(), undefined);
  });

  it('tightens a file that others could read when it rewrites it', { skip: !POSIX }, () => {
    const root = temporaryDirectory();
    const store = ConfigStore.forEnvironment({ XDG_CONFIG_HOME: root });
    mkdirSync(join(root, 'constellawp'), { recursive: true });
    writeFileSync(store.path, JSON.stringify({ version: 1, profiles: {} }));
    chmodSync(store.path, 0o644);

    assert.match(store.permissionWarning() ?? '', /can be read by other users/);

    store.setProfile('work', { token: TOKEN });

    assert.equal(statSync(store.path).mode & 0o777, 0o600);
    assert.equal(store.permissionWarning(), undefined);
  });

  it('keeps named profiles apart', () => {
    const store = new ConfigStore(join(temporaryDirectory(), 'constellawp', 'config.json'));

    store.setProfile('default', { token: TOKEN });
    store.setProfile('client-b', { token: '2|cwp_other', api_url: 'http://localhost:8000' });

    assert.equal(store.getProfile('default')?.token, TOKEN);
    assert.equal(store.getProfile('client-b')?.api_url, 'http://localhost:8000');
    assert.equal(store.getProfile('missing'), undefined);
    assert.equal(store.getProfile('toString'), undefined);

    assert.equal(store.removeProfile('default')?.token, TOKEN);
    assert.equal(store.removeProfile('default'), undefined);
    assert.deepEqual(Object.keys(JSON.parse(readFileSync(store.path, 'utf8')).profiles), ['client-b']);
  });

  it('reads a missing file as empty, and refuses a broken one', () => {
    const root = temporaryDirectory();
    const store = new ConfigStore(join(root, 'config.json'));

    assert.deepEqual(store.read(), { version: 1, profiles: {} });

    writeFileSync(store.path, '{ not json');
    assert.throws(() => store.read(), (error: unknown) => error instanceof CliError && /not valid JSON/.test(error.message));
  });

  it('validates profile names as a usage error', () => {
    assert.equal(validateProfileName('client-b.prod_2'), 'client-b.prod_2');

    for (const name of ['', '-x', '.hidden', 'with space', '__proto__', 'a/b', 'x'.repeat(65)]) {
      assert.throws(
        () => validateProfileName(name),
        (error: unknown) => error instanceof CliError && error.exitCode === ExitCode.Usage,
        name,
      );
    }
  });
});
