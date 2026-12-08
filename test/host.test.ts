import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  ConfigurationError,
  maskToken,
  normalizeApiUrl,
  originForToken,
  parseToken,
  resolveApiOrigin,
} from '../src/api/host.js';

const SECRET = `${'a1B2c3D4e5'.repeat(4)}0f1e2d3c`;

describe('host resolution from the token', () => {
  it('reads the region in the prefix', () => {
    assert.equal(originForToken(`12|cwp_ca_${SECRET}`), 'https://ca.constellawp.com');
    assert.equal(originForToken(`7|cwp_eu_${SECRET}`), 'https://eu.constellawp.com');
  });

  it('builds the host of any two-letter region, without a closed list', () => {
    assert.equal(originForToken(`3|cwp_zz_${SECRET}`), 'https://zz.constellawp.com');
  });

  it('sends a token without region to the ca cell', () => {
    assert.equal(originForToken(`12|cwp_${SECRET}`), 'https://ca.constellawp.com');
    assert.deepEqual(parseToken(`12|cwp_${SECRET}`), { id: '12', region: undefined });
  });

  it('refuses anything else with a clear message', () => {
    const refused = [
      '',
      SECRET,
      `cwp_${SECRET}`,
      `|cwp_${SECRET}`,
      `abc|cwp_${SECRET}`,
      `12|ghp_${SECRET}`,
      `12|cwp_CA_${SECRET}`,
      `12|cwp_can_${SECRET}`,
      `12|cwp_c_${SECRET}`,
      `12|cwp_ca_`,
      `12|cwp_ca_${SECRET}_x`,
      `12|cwp_${SECRET} `,
      `Bearer 12|cwp_${SECRET}`,
      `12|cwp_app.${SECRET}`,
    ];

    for (const token of refused) {
      assert.throws(
        () => originForToken(token),
        (error: unknown) => error instanceof ConfigurationError && /does not look like a ConstellaWP API token/.test(error.message),
        `"${token}" should be refused`,
      );
    }
  });

  it('never resolves to app.constellawp.com', () => {
    assert.throws(() => originForToken(`12|cwp_app_${SECRET}`), ConfigurationError);
  });
});

describe('CONSTELLAWP_API_URL', () => {
  const token = `12|cwp_ca_${SECRET}`;

  it('overrides the host read from the token', () => {
    assert.equal(resolveApiOrigin(token, 'https://dev.constellawp.com'), 'https://dev.constellawp.com');
    assert.equal(resolveApiOrigin(token, 'https://dev.constellawp.com/'), 'https://dev.constellawp.com');
    assert.equal(resolveApiOrigin(token, undefined), 'https://ca.constellawp.com');
    assert.equal(resolveApiOrigin(token, '  '), 'https://ca.constellawp.com');
  });

  it('still checks the token', () => {
    assert.throws(() => resolveApiOrigin('not-a-token', 'https://dev.constellawp.com'), ConfigurationError);
  });

  it('accepts plain http on this computer only', () => {
    assert.equal(normalizeApiUrl('http://localhost:8000'), 'http://localhost:8000');
    assert.equal(normalizeApiUrl('http://127.0.0.1:8000/'), 'http://127.0.0.1:8000');
    assert.equal(normalizeApiUrl('http://[::1]:8000'), 'http://[::1]:8000');
    assert.equal(normalizeApiUrl('http://constellawp.localhost'), 'http://constellawp.localhost');
    assert.throws(() => normalizeApiUrl('http://dev.constellawp.com'), /must use https/);
    assert.throws(() => normalizeApiUrl('http://localhost.example.com'), /must use https/);
    assert.throws(() => normalizeApiUrl('ftp://localhost'), /must use https/);
  });

  it('refuses the router, paths, credentials and non-URLs', () => {
    assert.throws(() => normalizeApiUrl('https://app.constellawp.com'), /routes browsers/);
    assert.throws(() => normalizeApiUrl('https://ca.constellawp.com/api/v1'), /origin only/);
    assert.throws(() => normalizeApiUrl('https://ca.constellawp.com/?x=1'), /origin only/);
    assert.throws(() => normalizeApiUrl('https://user:secret@ca.constellawp.com'), /user name or a password/);
    assert.throws(() => normalizeApiUrl('ca.constellawp.com'), /not a valid URL/);
  });
});

describe('maskToken', () => {
  it('keeps the ID, the prefix and the last four characters only', () => {
    assert.equal(maskToken(`12|cwp_ca_${SECRET}`), '12|cwp_ca_…2d3c');
    assert.equal(maskToken(`12|cwp_${SECRET}`), '12|cwp_…2d3c');
    assert.equal(maskToken('12|short'), '12|…');
    assert.equal(maskToken('garbage'), '…');
  });
});
