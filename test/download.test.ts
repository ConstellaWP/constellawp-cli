import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { checkLink, fileNameFromLink, safeFileName } from '../src/cli/download.js';
import { ExitCode } from '../src/cli/errors.js';
import { backup, runCli, SHOP, startFakeApi, temporaryDirectory, TOKEN, type FakeApi } from './helpers.js';

const ARCHIVE = randomBytes(300_000);
const BACKUPS = [
  backup('dddddddd-0000-4000-8000-000000000003', '2026-12-08T10:00:00Z', 'database-only'),
  backup('dddddddd-0000-4000-8000-000000000002', '2026-12-07T10:00:00Z', 'full'),
  backup('dddddddd-0000-4000-8000-000000000001', '2026-12-06T10:00:00Z', 'full'),
];

function storageRequests(api: FakeApi) {
  return api.requests.filter((request) => request.url.startsWith('/storage/'));
}

describe('backups download (C.3)', () => {
  describe('a download cut short', () => {
    let api: FakeApi;

    before(async () => {
      api = await startFakeApi({ backups: { [SHOP.id]: BACKUPS }, archive: ARCHIVE, cutArchiveAt: 100_000 });
    });

    after(() => api.close());

    it('--latest takes the newest full backup, resumes after the cut, and never sends the token to the storage', async () => {
      const dir = temporaryDirectory();
      const result = await runCli(['backups', 'download', 'shop.example.com', '--latest', '-o', `${dir}/`], {
        env: { CONSTELLAWP_TOKEN: TOKEN, CONSTELLAWP_API_URL: api.origin },
      });
      const saved = join(dir, 'shop-2026-12-08-full.zip');
      const storage = storageRequests(api);

      assert.equal(result.code, ExitCode.Ok, result.stderr);
      assert.equal(result.stdout.trim(), saved);
      assert.ok(readFileSync(saved).equals(ARCHIVE));
      assert.equal(existsSync(`${saved}.part`), false);
      assert.equal(existsSync(`${saved}.part.json`), false);
      assert.match(api.requests.find((request) => request.url.endsWith('/download-url'))?.url ?? '', /backups\/dddddddd-0000-4000-8000-000000000002\/download-url$/);
      assert.equal(storage.length, 2);
      assert.equal(storage[0]?.headers.range, undefined);
      assert.match(storage[1]?.headers.range ?? '', /^bytes=\d+-$/);
      assert.ok(storage.every((request) => request.headers.authorization === undefined));
      assert.match(result.stderr, /Download interrupted/);
      assert.match(result.stderr, /Saved 293 KB/);
    });
  });

  describe('across runs', () => {
    let api: FakeApi;
    let env: Record<string, string>;

    before(async () => {
      api = await startFakeApi({ backups: { [SHOP.id]: BACKUPS }, archive: ARCHIVE });
      env = { CONSTELLAWP_TOKEN: TOKEN, CONSTELLAWP_API_URL: api.origin };
    });

    after(() => api.close());

    it('resumes a .part left by an earlier run of the same backup', async () => {
      const dir = temporaryDirectory();
      const target = join(dir, 'archive.zip');
      const id = BACKUPS[2]?.id as string;

      writeFileSync(`${target}.part`, ARCHIVE.subarray(0, 123_456));
      writeFileSync(`${target}.part.json`, JSON.stringify({ backup_id: id, size_bytes: ARCHIVE.length }));

      const result = await runCli(['backups', 'download', 'shop', id, '-o', target, '--json'], { env });
      const printed = JSON.parse(result.stdout) as { path: string; size_bytes: number; backup_id: string };

      assert.equal(result.code, ExitCode.Ok, result.stderr);
      assert.ok(readFileSync(target).equals(ARCHIVE));
      assert.equal(storageRequests(api).at(-1)?.headers.range, 'bytes=123456-');
      assert.equal(printed.path, target);
      assert.equal(printed.size_bytes, ARCHIVE.length);
      assert.equal(printed.backup_id, id);
      assert.match(result.stderr, /Resuming the download/);
      assert.match(result.stderr, /resumed at 121 KB/);
    });

    it('starts over when the .part belongs to another backup', async () => {
      const dir = temporaryDirectory();
      const target = join(dir, 'archive.zip');

      writeFileSync(`${target}.part`, 'not this backup');
      writeFileSync(`${target}.part.json`, JSON.stringify({ backup_id: 'another', size_bytes: 15 }));

      const result = await runCli(['backups', 'download', 'shop', BACKUPS[1]?.id as string, '-o', target], { env });

      assert.equal(result.code, ExitCode.Ok, result.stderr);
      assert.ok(readFileSync(target).equals(ARCHIVE));
      assert.equal(storageRequests(api).at(-1)?.headers.range, undefined);
    });

    it('does not replace a file without --force', async () => {
      const dir = temporaryDirectory();
      const target = join(dir, 'archive.zip');
      writeFileSync(target, 'keep me');

      const refused = await runCli(['backups', 'download', 'shop', '--latest', '-o', target], { env });
      assert.equal(refused.code, ExitCode.Usage);
      assert.match(refused.stderr, /already there/);
      assert.equal(readFileSync(target, 'utf8'), 'keep me');

      const forced = await runCli(['backups', 'download', 'shop', '--latest', '-o', target, '--force'], { env });
      assert.equal(forced.code, ExitCode.Ok, forced.stderr);
      assert.ok(readFileSync(target).equals(ARCHIVE));
    });

    it('needs a backup ID or --latest, and says when the ID is unknown', async () => {
      assert.equal((await runCli(['backups', 'download', 'shop'], { env })).code, ExitCode.Usage);
      assert.equal((await runCli(['backups', 'download', 'shop', 'x', '--latest'], { env })).code, ExitCode.Usage);

      const unknown = await runCli(['backups', 'download', 'shop', 'dddddddd-9999-4000-8000-000000000000'], { env });
      assert.equal(unknown.code, ExitCode.NotFound);
      assert.match(unknown.stderr, /No backup dddddddd-9999-/);
    });
  });
});

describe('download links', () => {
  it('reads the file name from the presigned link', () => {
    const disposition = encodeURIComponent('attachment; filename="atelier-nord-2026-12-08-full.zip"');

    assert.equal(fileNameFromLink(`https://bucket.example/a/b.zip?response-content-disposition=${disposition}`), 'atelier-nord-2026-12-08-full.zip');
    assert.equal(fileNameFromLink('https://bucket.example/backups/site/2026.tar.gz?X-Amz-Signature=x'), '2026.tar.gz');
    assert.equal(fileNameFromLink('https://bucket.example/backups/site/archive'), undefined);
  });

  it('never keeps a directory or a hidden name', () => {
    assert.equal(safeFileName('../../etc/passwd'), 'passwd');
    assert.equal(safeFileName('..\\..\\x.zip'), 'x.zip');
    assert.equal(safeFileName('.hidden.zip'), 'hidden.zip');
    assert.equal(safeFileName('a\u001b[31m.zip'), 'a[31m.zip');
  });

  it('accepts https, and http on this computer only', () => {
    assert.equal(checkLink('https://s3.example.com/x').protocol, 'https:');
    assert.equal(checkLink('http://127.0.0.1:9000/x').hostname, '127.0.0.1');
    assert.throws(() => checkLink('http://s3.example.com/x'), /instead of https/);
    assert.throws(() => checkLink('file:///etc/passwd'), /instead of https/);
  });
});
