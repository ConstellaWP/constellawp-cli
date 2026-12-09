/** Exit codes, stable for scripts. */
export const ExitCode = {
  Ok: 0,
  /** Anything else: no answer, a server error, an unexpected answer. */
  Error: 1,
  /** The command line is wrong, or the API refused the values it carried. */
  Usage: 2,
  /** A job the command waited for failed. */
  JobFailed: 3,
  /** A job the command waited for finished with errors on some items. */
  JobFinishedWithErrors: 4,
  /** Not logged in, or the token was refused (unknown, expired, revoked). */
  Unauthenticated: 5,
  /** The token, the role or the plan does not allow it. */
  Forbidden: 6,
  /** No such site, job or backup, or it is out of the token's reach. */
  NotFound: 7,
  /** Not now: the site is busy, or too many requests. Try again later. */
  TryLater: 8,
  /** The site's state refuses it: read only, not connected, no backup storage, a job that cannot run again… */
  Refused: 9,
  /** `--wait` or `jobs watch` stopped at `--timeout`; the job goes on. */
  Timeout: 124,
  Interrupted: 130,
} as const;

export type ExitCodeValue = (typeof ExitCode)[keyof typeof ExitCode];

/** An error the CLI reports as one message, with an optional hint, then exits with `exitCode`. */
export class CliError extends Error {
  override name = 'CliError';

  constructor(
    message: string,
    readonly exitCode: ExitCodeValue = ExitCode.Error,
    readonly hint?: string,
  ) {
    super(message);
  }
}

/** The command line itself is wrong: a missing argument, a flag that is needed. */
export class UsageError extends CliError {
  override name = 'UsageError';

  constructor(message: string, hint?: string) {
    super(message, ExitCode.Usage, hint);
  }
}

/** Leaves with an exit code, everything already said: a job that ended badly, for example. */
export class ExitSilently extends CliError {
  override name = 'ExitSilently';

  constructor(exitCode: ExitCodeValue) {
    super('', exitCode);
  }
}

/**
 * The exit code for each error code of the API. A code not listed falls back
 * on its HTTP status (see `exitCodeForApiError`).
 */
export const API_ERROR_EXIT_CODES: Readonly<Record<string, ExitCodeValue>> = {
  // The CLI sent something the API does not take: a bug to report
  invalid_idempotency_key: ExitCode.Error,
  idempotency_key_reused: ExitCode.Error,

  // Values the API refused
  validation_failed: ExitCode.Usage,
  backup_choice_required: ExitCode.Usage,
  bad_request: ExitCode.Usage,

  // Authentication
  unauthenticated: ExitCode.Unauthenticated,
  token_expired: ExitCode.Unauthenticated,

  // Permission
  forbidden: ExitCode.Forbidden,
  missing_ability: ExitCode.Forbidden,
  forbidden_role: ExitCode.Forbidden,
  email_unverified: ExitCode.Forbidden,
  plan_required: ExitCode.Forbidden,
  actions_disabled: ExitCode.Forbidden,
  site_out_of_token_scope: ExitCode.Forbidden,

  // Not there
  not_found: ExitCode.NotFound,

  // Not now
  site_busy: ExitCode.TryLater,
  idempotency_in_progress: ExitCode.TryLater,
  rate_limited: ExitCode.TryLater,
  action_quota_reached: ExitCode.TryLater,

  // Refused by the state of the site, the backup or the job
  no_backup_destination: ExitCode.Refused,
  site_read_only: ExitCode.Refused,
  site_inactive: ExitCode.Refused,
  site_unreachable: ExitCode.Refused,
  site_disconnected: ExitCode.Refused,
  site_revoked: ExitCode.Refused,
  agent_too_old: ExitCode.Refused,
  core_managed_by_host: ExitCode.Refused,
  job_not_retryable: ExitCode.Refused,
  dispatch_failed: ExitCode.Refused,
  backup_expired: ExitCode.Refused,
  backup_unavailable: ExitCode.Refused,
  nothing_to_update: ExitCode.Refused,
};

/** The exit code for an API error: by its code, else by its HTTP status. */
export function exitCodeForApiError(status: number, code: string | undefined): ExitCodeValue {
  if (code !== undefined && Object.hasOwn(API_ERROR_EXIT_CODES, code)) {
    return API_ERROR_EXIT_CODES[code] as ExitCodeValue;
  }

  switch (status) {
    case 401:
      return ExitCode.Unauthenticated;
    case 403:
      return ExitCode.Forbidden;
    case 404:
      return ExitCode.NotFound;
    case 429:
      return ExitCode.TryLater;
    case 409:
    case 422:
      return ExitCode.Refused;
    default:
      return ExitCode.Error;
  }
}
