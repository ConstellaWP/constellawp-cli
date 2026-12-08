import { ApiClient, ApiError } from '../api/client.js';
import { ConfigurationError, normalizeApiUrl, parseToken } from '../api/host.js';
import { ConfigStore, DEFAULT_PROFILE } from './config.js';
import { CliError, ExitCode } from './errors.js';
import { clean, Output, type Environment, type OutputStream } from './output.js';
import type { SecretInput } from './prompt.js';
import { userAgent } from './version.js';

export interface Io {
  stdin: SecretInput & AsyncIterable<string | Buffer>;
  stdout: OutputStream;
  stderr: OutputStream;
  env: Environment;
}

/** What every command gets: where to write, where credentials live, how it was called. */
export class Context {
  readonly output: Output;
  readonly store: ConfigStore;

  constructor(
    readonly io: Io,
    /** `constellawp` or `cswp`, for the hints. */
    readonly bin: string,
  ) {
    this.output = new Output(io.stdout, io.stderr, io.env);
    this.store = ConfigStore.forEnvironment(io.env);
  }

  get env(): Environment {
    return this.io.env;
  }

  /** `CONSTELLAWP_TOKEN`, trimmed, when set. */
  get envToken(): string | undefined {
    return nonEmpty(this.env.CONSTELLAWP_TOKEN);
  }

  /** `CONSTELLAWP_API_URL`, trimmed, when set. */
  get envApiUrl(): string | undefined {
    return nonEmpty(this.env.CONSTELLAWP_API_URL);
  }

  /** `auth login`, with `--profile` when it is not the default one. */
  loginCommand(profile: string): string {
    return `${this.bin} auth login${profile === DEFAULT_PROFILE ? '' : ` --profile ${profile}`}`;
  }

  /**
   * The token to use: `CONSTELLAWP_TOKEN` when set, otherwise the one saved
   * for the profile. The address follows `CONSTELLAWP_API_URL`, then the
   * profile, then the token's region.
   */
  credentials(profile: string): Credentials {
    const apiUrl = this.envApiUrl;
    const envToken = this.envToken;

    if (envToken !== undefined) {
      return { token: envToken, apiUrl, source: 'env', profile };
    }

    const warning = this.store.permissionWarning();

    if (warning !== undefined) {
      this.output.warn(warning);
    }

    const saved = this.store.getProfile(profile);

    if (saved === undefined) {
      throw new CliError(
        profile === DEFAULT_PROFILE ? 'You are not logged in.' : `You are not logged in with the profile "${profile}".`,
        ExitCode.Error,
        `Run: ${this.loginCommand(profile)}\nIn a script, set CONSTELLAWP_TOKEN instead.`,
      );
    }

    return { token: saved.token, apiUrl: apiUrl ?? saved.api_url, source: 'profile', profile };
  }

  /** An API client for these credentials, with a message that names the faulty setting. */
  client(credentials: Credentials): ApiClient {
    const tokenSource = credentials.source === 'env' ? 'CONSTELLAWP_TOKEN' : `The token saved for the profile "${credentials.profile}"`;

    try {
      parseToken(credentials.token);
    } catch (error) {
      throw configurationError(error, tokenSource);
    }

    if (credentials.apiUrl !== undefined) {
      const urlSource = this.envApiUrl !== undefined ? 'CONSTELLAWP_API_URL' : `The address saved for the profile "${credentials.profile}"`;

      try {
        normalizeApiUrl(credentials.apiUrl);
      } catch (error) {
        throw configurationError(error, urlSource);
      }
    }

    return new ApiClient({
      token: credentials.token,
      apiUrl: credentials.apiUrl,
      userAgent: userAgent(),
      language: 'en',
    });
  }

  /** Turns an API error into what the person needs to read, and what to do next. */
  describeApiError(error: ApiError, credentials: Credentials, origin: string): CliError {
    const host = new URL(origin).host;
    const where = error.status > 0 ? ` (HTTP ${error.status}${error.code ? `, ${error.code}` : ''})` : '';

    if (error.status === 401) {
      const which = credentials.source === 'env' ? 'CONSTELLAWP_TOKEN' : 'Your saved token';

      return new CliError(
        `${which} was refused by ${host}: it is invalid, expired or revoked.`,
        ExitCode.Error,
        credentials.source === 'env'
          ? `Create a new token at ${origin}/settings/security and set CONSTELLAWP_TOKEN to it.`
          : `Log in again: ${this.loginCommand(credentials.profile)}`,
      );
    }

    if (error.status === 403) {
      return new CliError(
        `${clean(error.message)}${where}`,
        ExitCode.Error,
        error.code === 'missing_ability' || error.code === 'site_out_of_token_scope'
          ? `This token does not give that access. Create one that does at ${origin}/settings/security`
          : undefined,
      );
    }

    if (error.status === 429) {
      const wait = error.retryAfterSeconds !== undefined ? ` Try again in ${error.retryAfterSeconds} s.` : ' Try again in a minute.';

      return new CliError(`Too many requests to ${host}.${wait}`, ExitCode.Error, clean(error.message));
    }

    if (error.status >= 500) {
      return new CliError(`${host} could not answer${where}. Try again in a moment.`);
    }

    return new CliError(`${clean(error.message)}${where}`);
  }
}

export interface Credentials {
  token: string;
  apiUrl: string | undefined;
  source: 'env' | 'profile';
  profile: string;
}

function configurationError(error: unknown, source: string): unknown {
  return error instanceof ConfigurationError ? new CliError(`${source}: ${error.message}`) : error;
}

function nonEmpty(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed === undefined || trimmed === '' ? undefined : trimmed;
}
