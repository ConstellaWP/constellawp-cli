/** Exit codes, stable for scripts. */
export const ExitCode = {
  Ok: 0,
  Error: 1,
  Usage: 2,
  JobFailed: 3,
  JobFinishedWithErrors: 4,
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
