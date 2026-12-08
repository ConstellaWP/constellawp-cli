import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { bytes, relativeTime } from '../src/cli/format.js';
import { clean, colorEnabled, painter, renderTable } from '../src/cli/output.js';

describe('colour', () => {
  it('is on for a terminal only', () => {
    assert.equal(colorEnabled({ write: () => true, isTTY: true }, {}), true);
    assert.equal(colorEnabled({ write: () => true, isTTY: false }, {}), false);
    assert.equal(colorEnabled({ write: () => true }, {}), false);
  });

  it('is off with NO_COLOR or TERM=dumb', () => {
    assert.equal(colorEnabled({ write: () => true, isTTY: true }, { NO_COLOR: '1' }), false);
    assert.equal(colorEnabled({ write: () => true, isTTY: true }, { NO_COLOR: '' }), true);
    assert.equal(colorEnabled({ write: () => true, isTTY: true }, { TERM: 'dumb' }), false);
  });

  it('leaves text alone when off', () => {
    assert.equal(painter(false).red('x'), 'x');
    assert.equal(painter(true).red('x'), '\u001b[31mx\u001b[39m');
  });
});

describe('tables', () => {
  it('aligns columns and strips control characters from API text', () => {
    const table = renderTable(
      [
        { header: 'Name', value: (row: { name: string; size: string }) => row.name },
        { header: 'Size', value: (row: { name: string; size: string }) => row.size },
      ],
      [
        { name: 'Shop', size: '1 GB' },
        { name: 'Evil\u001b[2Jsite', size: '2 MB' },
      ],
      painter(false),
    );

    assert.equal(table, ['NAME         SIZE', 'Shop         1 GB', 'Evil[2Jsite  2 MB'].join('\n'));
    assert.equal(clean('a\u0007b\nc'), 'abc');
  });
});

describe('formatting', () => {
  it('formats sizes and relative dates', () => {
    assert.equal(bytes(734_003_200), '700 MB');
    assert.equal(bytes(1_500_000_000), '1.4 GB');
    assert.equal(bytes(null), '—');

    const now = new Date('2026-12-08T12:00:00Z');
    assert.equal(relativeTime('2026-12-08T09:00:00Z', now), '3 hours ago');
    assert.equal(relativeTime('2026-12-07T12:00:00Z', now), 'yesterday');
    assert.equal(relativeTime('2027-01-07T12:00:00Z', now), 'next month');
    assert.equal(relativeTime('2026-12-08T11:59:30Z', now), 'just now');
    assert.equal(relativeTime(null, now), '—');
  });
});
