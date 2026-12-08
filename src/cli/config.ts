/**
 * Saved credentials: `$XDG_CONFIG_HOME/constellawp/config.json`, by default
 * `~/.config/constellawp/config.json`. The file holds tokens, so it is written
 * with mode 0600 in a directory with mode 0700, as GitHub CLI does when it
 * has no keychain.
 */

import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { CliError, UsageError } from './errors.js';

export const DEFAULT_PROFILE = 'default';

const PROFILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const FILE_MODE = 0o600;
const DIR_MODE = 0o700;

export interface Profile {
  token: string;
  /** Set when the token was saved against an address given by hand (development). */
  api_url?: string;
  user?: { name: string; email: string; role: string };
  organization?: { id: string; name: string };
  saved_at?: string;
}

export interface ConfigFile {
  version: 1;
  profiles: Record<string, Profile>;
}

export function configDirectory(env: Record<string, string | undefined>): string {
  const xdg = env.XDG_CONFIG_HOME;
  // The XDG specification says to ignore a relative value.
  const base = xdg !== undefined && xdg !== '' && isAbsolute(xdg) ? xdg : join(homedir(), '.config');

  return join(base, 'constellawp');
}

export function validateProfileName(name: string): string {
  if (!PROFILE_NAME.test(name)) {
    throw new UsageError(
      `"${name}" is not a valid profile name.`,
      'Use letters, digits, dots, dashes or underscores, starting with a letter or a digit.',
    );
  }

  return name;
}

export class ConfigStore {
  constructor(readonly path: string) {}

  static forEnvironment(env: Record<string, string | undefined>): ConfigStore {
    return new ConfigStore(join(configDirectory(env), 'config.json'));
  }

  read(): ConfigFile {
    let text: string;

    try {
      text = readFileSync(this.path, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return { version: 1, profiles: {} };
      }

      throw new CliError(`Could not read ${this.path}: ${(error as Error).message}`);
    }

    let parsed: unknown;

    try {
      parsed = JSON.parse(text);
    } catch {
      throw new CliError(`${this.path} is not valid JSON.`, undefined, 'Fix it, or delete it and log in again.');
    }

    const profiles = (parsed as { profiles?: unknown } | null)?.profiles;

    if (typeof profiles !== 'object' || profiles === null || Array.isArray(profiles)) {
      return { version: 1, profiles: {} };
    }

    const valid: Record<string, Profile> = {};

    for (const [name, profile] of Object.entries(profiles as Record<string, unknown>)) {
      if (PROFILE_NAME.test(name) && isProfile(profile)) {
        valid[name] = profile;
      }
    }

    return { version: 1, profiles: valid };
  }

  getProfile(name: string): Profile | undefined {
    const { profiles } = this.read();
    return Object.hasOwn(profiles, name) ? profiles[name] : undefined;
  }

  setProfile(name: string, profile: Profile): void {
    const config = this.read();
    config.profiles[name] = profile;
    this.write(config);
  }

  /** Returns the removed profile, if there was one. */
  removeProfile(name: string): Profile | undefined {
    const config = this.read();

    if (!Object.hasOwn(config.profiles, name)) {
      return undefined;
    }

    const removed = config.profiles[name];
    delete config.profiles[name];
    this.write(config);

    return removed;
  }

  /** Writes the whole file atomically, readable by its owner only. */
  write(config: ConfigFile): void {
    const directory = dirname(this.path);

    if (!existsSync(directory)) {
      mkdirSync(directory, { recursive: true, mode: DIR_MODE });
    }

    const temporary = `${this.path}.${process.pid}.tmp`;

    try {
      writeFileSync(temporary, `${JSON.stringify(config, null, 2)}\n`, { mode: FILE_MODE, flag: 'wx' });
      chmodSync(temporary, FILE_MODE);
      renameSync(temporary, this.path);
    } catch (error) {
      try {
        unlinkSync(temporary);
      } catch {
        // Nothing to clean up.
      }

      throw new CliError(`Could not write ${this.path}: ${(error as Error).message}`);
    }
  }

  /** A warning when other users can read the file. */
  permissionWarning(): string | undefined {
    if (process.platform === 'win32') {
      return undefined;
    }

    try {
      const mode = statSync(this.path).mode & 0o777;

      if ((mode & 0o077) !== 0) {
        return `${this.path} can be read by other users of this computer. Run: chmod 600 "${this.path}"`;
      }
    } catch {
      // No file: nothing to warn about.
    }

    return undefined;
  }
}

function isProfile(value: unknown): value is Profile {
  return (
    typeof value === 'object'
    && value !== null
    && typeof (value as { token?: unknown }).token === 'string'
    && (value as { token: string }).token !== ''
  );
}
