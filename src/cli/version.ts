import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PACKAGE_NAME = 'constellawp';

/** The version in the package's own package.json, found by walking up from this file. */
export const VERSION = readVersion();

/** `ConstellaWP-CLI/1.0.0 (Node/22.12.0; darwin)`: ConstellaWP shows it as the token's last use. */
export function userAgent(): string {
  return `ConstellaWP-CLI/${VERSION} (Node/${process.versions.node}; ${process.platform})`;
}

function readVersion(): string {
  let dir = dirname(fileURLToPath(import.meta.url));

  for (let depth = 0; depth < 6; depth += 1) {
    try {
      const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { name?: unknown; version?: unknown };

      if (pkg.name === PACKAGE_NAME && typeof pkg.version === 'string') {
        return pkg.version;
      }
    } catch {
      // No package.json here: keep walking up.
    }

    const parent = dirname(dir);

    if (parent === dir) {
      break;
    }

    dir = parent;
  }

  return '0.0.0-unknown';
}
