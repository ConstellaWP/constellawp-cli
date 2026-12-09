#!/usr/bin/env node
// Points the Homebrew formula at a version that is live on npm: rewrites
// `url` and `sha256` in packaging/homebrew/constellawp.rb from the registry.
//
//   node scripts/update-formula.mjs 0.1.0
//
// The archive is downloaded from registry.npmjs.org and checked against the
// registry's own integrity hash before its SHA-256 is written.

import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const PACKAGE = 'constellawp';
const REGISTRY = 'https://registry.npmjs.org';
const FORMULA = fileURLToPath(new URL('../packaging/homebrew/constellawp.rb', import.meta.url));

const version = process.argv[2]?.replace(/^v/, '');

if (!version || !/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version)) {
  console.error('Usage: node scripts/update-formula.mjs <version>, such as 0.1.0');
  process.exit(2);
}

const manifestResponse = await fetch(`${REGISTRY}/${PACKAGE}/${version}`);

if (!manifestResponse.ok) {
  console.error(`${PACKAGE}@${version} is not on npm (HTTP ${manifestResponse.status}). Approve the staged version first.`);
  process.exit(1);
}

const manifest = await manifestResponse.json();
const tarball = manifest.dist?.tarball;
const integrity = manifest.dist?.integrity;

if (typeof tarball !== 'string' || !tarball.startsWith(`${REGISTRY}/`) || typeof integrity !== 'string') {
  console.error('The registry answered without a tarball URL on registry.npmjs.org or an integrity hash.');
  process.exit(1);
}

const archiveResponse = await fetch(tarball);

if (!archiveResponse.ok) {
  console.error(`Could not download ${tarball} (HTTP ${archiveResponse.status}).`);
  process.exit(1);
}

const archive = Buffer.from(await archiveResponse.arrayBuffer());
const [algorithm, expected] = integrity.split('-', 2);
const actual = createHash(algorithm).update(archive).digest('base64');

if (actual !== expected) {
  console.error(`The archive does not match the registry's ${algorithm} integrity hash: not written.`);
  process.exit(1);
}

const sha256 = createHash('sha256').update(archive).digest('hex');
const formula = readFileSync(FORMULA, 'utf8')
  .replace(/^(\s*url\s+)"[^"]*"/m, `$1"${tarball}"`)
  .replace(/^(\s*sha256\s+)"[^"]*"/m, `$1"${sha256}"`);

writeFileSync(FORMULA, formula);
console.log(`packaging/homebrew/constellawp.rb now installs ${PACKAGE} ${version}:\n  url    ${tarball}\n  sha256 ${sha256}`);
