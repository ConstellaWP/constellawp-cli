import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CliError, ExitCode } from '../src/cli/errors.js';
import { findSite, normalizeAddress } from '../src/cli/site-resolver.js';
import { site, SITES } from './helpers.js';

describe('<site> argument', () => {
  it('matches an ID', () => {
    assert.equal(findSite(SITES, '22222222-2222-4222-8222-222222222222').name, 'Example Blog');
    assert.equal(findSite(SITES, '22222222-2222-4222-8222-222222222222'.toUpperCase()).name, 'Example Blog');
  });

  it('matches a domain, with or without scheme, www or trailing slash', () => {
    for (const query of ['shop.example.com', 'https://shop.example.com/', 'SHOP.example.com', 'www.shop.example.com']) {
      assert.equal(findSite(SITES, query).name, 'Example Shop', query);
    }

    assert.equal(findSite(SITES, 'blog.example.com').name, 'Example Blog');
  });

  it('matches a whole name, then an unambiguous part of it', () => {
    assert.equal(findSite(SITES, 'atelier nord').name, 'Atelier Nord');
    assert.equal(findSite(SITES, 'nord').name, 'Atelier Nord');
    assert.equal(findSite(SITES, 'shop').name, 'Example Shop');
  });

  it('prefers an exact name to a partial one', () => {
    const sites = [site('a', 'Acme', 'https://acme.example'), site('b', 'Acme Staging', 'https://staging.acme.example')];

    assert.equal(findSite(sites, 'acme').id, 'a');
  });

  it('refuses an ambiguous part and lists the candidates', () => {
    assert.throws(
      () => findSite(SITES, 'example'),
      (error: unknown) =>
        error instanceof CliError
        && error.exitCode === ExitCode.Usage
        && /matches 2 sites/.test(error.message)
        && error.message.includes('shop.example.com')
        && error.message.includes('www.blog.example.com'),
    );
  });

  it('says when nothing matches', () => {
    assert.throws(
      () => findSite(SITES, 'nothing-like-this'),
      (error: unknown) => error instanceof CliError && error.exitCode === ExitCode.NotFound && /No site matches "nothing-like-this"/.test(error.message),
    );
    assert.throws(
      () => findSite(SITES, '  '),
      (error: unknown) => error instanceof CliError && error.exitCode === ExitCode.Usage,
    );
  });

  it('normalizes addresses', () => {
    assert.equal(normalizeAddress('HTTPS://www.Example.com/blog/?x=1#top'), 'example.com/blog');
  });
});
