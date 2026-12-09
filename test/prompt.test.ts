import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { describe, it } from 'node:test';
import { CliError, ExitCode } from '../src/cli/errors.js';
import { askYesNo } from '../src/cli/prompt.js';

function answer(lines: string[], defaultYes: boolean): { result: Promise<boolean>; asked: () => string } {
  const input = new PassThrough();
  const output = new PassThrough();
  let asked = '';
  output.on('data', (chunk: Buffer) => (asked += chunk.toString('utf8')));

  const result = askYesNo('Take a backup first?', defaultYes, input, output);

  for (const line of lines) {
    input.write(`${line}\n`);
  }

  return { result, asked: () => asked };
}

describe('askYesNo', () => {
  it('shows the default and takes it on Enter', async () => {
    const yes = answer([''], true);
    assert.equal(await yes.result, true);
    assert.match(yes.asked(), /Take a backup first\? \[Y\/n\] /);

    const no = answer([''], false);
    assert.equal(await no.result, false);
    assert.match(no.asked(), /\[y\/N\]/);
  });

  it('reads y, yes, n and no, and asks again otherwise', async () => {
    assert.equal(await answer(['YES'], false).result, true);
    assert.equal(await answer(['n'], true).result, false);

    const again = answer(['maybe', 'y'], false);
    assert.equal(await again.result, true);
    assert.match(again.asked(), /Answer y \(yes\) or n \(no\)\./);
  });

  it('cancels when the input ends', async () => {
    const input = new PassThrough();
    const result = askYesNo('Go?', true, input, new PassThrough());
    input.end();

    await assert.rejects(result, (error: unknown) => error instanceof CliError && error.exitCode === ExitCode.Interrupted);
  });
});
