import { ApiClient, ApiError } from '../api/client.js';
import { ConfigurationError, normalizeApiUrl, parseToken } from '../api/host.js';
import { ConfigStore, DEFAULT_PROFILE } from './config.js';
import { CliError, ExitCode, exitCodeForApiError } from './errors.js';
import { clean, Output, type Environment, type OutputStream } from './output.js';
import type { SecretInput } from './prompt.js';
import { userAgent } from './version.js';

export interface Io {
  stdin: SecretInput & AsyncIterable<string | Buffer>;
  stdout: OutputStream;
  stderr: OutputStream;
  env: Environment;
  /**
   * Calls `handler` on Ctrl-C instead of ending the process, until the
   * returned function is called. Absent where nothing can interrupt.
   */
  onInterrupt?(handler: () => void): () => void;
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
        ExitCode.Unauthenticated,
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

  /**
   * Turns an API error into what the person needs to read, what to do next,
   * and the exit code its `code` maps to.
   */
  describeApiError(error: ApiError, credentials: Credentials, origin: string, about: ErrorContext = {}): CliError {
    const host = new URL(origin).host;
    const exitCode = exitCodeForApiError(error.status, error.code);
    const where = error.status > 0 ? ` (HTTP ${error.status}${error.code ? `, ${error.code}` : ''})` : '';
    const tokensPage = `${origin}${TOKENS_PATH}`;
    const which = credentials.source === 'env' ? 'CONSTELLAWP_TOKEN' : 'Your saved token';
    const message = clean(error.message);

    if (error.status === 401) {
      const expired = error.code === 'token_expired';

      return new CliError(
        expired ? `${which} has expired.` : `${which} was refused by ${host}: it is invalid, expired or revoked.`,
        exitCode,
        credentials.source === 'env'
          ? `${expired ? 'Extend it, or create a new one,' : 'Create a new token'} at ${tokensPage} and set CONSTELLAWP_TOKEN to it.`
          : `${expired ? `Extend it at ${tokensPage}, or log` : 'Log'} in again: ${this.loginCommand(credentials.profile)}`,
      );
    }

    if (error.status === 404 && about.notFound !== undefined) {
      return new CliError(about.notFound, exitCode, about.notFoundHint);
    }

    switch (error.code) {
      case 'missing_ability':
      case 'site_out_of_token_scope':
        return new CliError(
          `${message}${where}`,
          exitCode,
          `This token does not give that access${about.ability ? ` (it needs ${about.ability})` : ''}. `
            + `Create one that does at ${tokensPage}${tokenAdvice(about.ability)}.`,
        );
      case 'site_busy':
        return new CliError(
          `${message}${where}`,
          exitCode,
          error.job !== undefined
            ? `Follow the job holding the site: ${this.bin} jobs watch ${error.job.id}`
            : 'Try again once it is over.',
        );
      case 'rate_limited':
      case 'action_quota_reached': {
        const wait = error.retryAfterSeconds !== undefined ? `Try again in ${waitWords(error.retryAfterSeconds)}.` : 'Try again later.';

        return new CliError(
          error.code === 'rate_limited' ? `Too many requests to ${host}. ${wait}` : `${message} ${wait}`,
          exitCode,
          error.code === 'rate_limited' ? message : undefined,
        );
      }
      case 'validation_failed':
        return new CliError(`${message}${where}`, exitCode, validationLines(error.errors, message));
      case 'idempotency_key_reused':
      case 'invalid_idempotency_key':
        return new CliError(`${message}${where}`, exitCode, 'This is a bug in the CLI: please report it with the command you ran.');
      default:
        break;
    }

    if (error.status === 0 || error.status >= 500) {
      return new CliError(error.status >= 500 ? `${host} could not answer${where}. Try again in a moment.` : message, exitCode);
    }

    return new CliError(`${message}${where}`, exitCode);
  }
}

/** What a command knows about an error that the API cannot say. */
export interface ErrorContext {
  /** The message for a 404: "No job a1b2…". */
  notFound?: string;
  notFoundHint?: string;
  /** The ability the call needs, named in the hint of `missing_ability`. */
  ability?: string;
}

/**
 * Which preset of the API tokens page gives an ability. "Read and maintenance"
 * covers reading and acting; downloading backups is only in "Custom" (with
 * "Backup downloads" ticked) and in the Local add-on's preset.
 */
function tokenAdvice(ability: string | undefined): string {
  if (ability === 'backups:download') {
    return ': pick "Custom (access)" and tick "Backup downloads", with what else you need';
  }

  return ', such as one with the "Read and maintenance" preset';
}

/** Where tokens are created and extended in ConstellaWP: Settings → API tokens. */
export const TOKENS_PATH = '/settings/api-tokens';

function waitWords(seconds: number): string {
  if (seconds < 90) {
    return `${seconds} s`;
  }

  return seconds < 5400 ? `${Math.round(seconds / 60)} min` : `${Math.round(seconds / 3600)} h`;
}

/** One line per field error, unless the only one is the message itself. */
function validationLines(errors: Record<string, string[]> | undefined, message: string): string | undefined {
  if (errors === undefined) {
    return undefined;
  }

  const entries = Object.entries(errors).flatMap(([field, messages]) =>
    (Array.isArray(messages) ? messages : [String(messages)]).map((text) => [clean(field), clean(String(text))] as const),
  );

  if (entries.length === 0 || (entries.length === 1 && entries[0]?.[1] === message)) {
    return undefined;
  }

  return entries.map(([field, text]) => `  ${field}: ${text}`).join('\n');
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
