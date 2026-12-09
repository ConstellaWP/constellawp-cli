import type { Job } from '../../api/types.js';
import type { Context } from '../context.js';
import { ExitCode, ExitSilently, UsageError } from '../errors.js';
import { parseDuration } from '../format.js';
import { exitCodeForJob, followJob, reportFinished } from '../watch.js';
import type { Session } from './shared.js';

/** `--wait` and `--timeout`, on the commands that start a job. */
export interface WaitOptions {
  wait?: boolean;
  timeout?: string;
}

/** `--timeout` in seconds; undefined without it. `--timeout` alone, without `--wait`, is a mistake. */
export function parseTimeout(options: WaitOptions, needsWait = true): number | undefined {
  if (options.timeout === undefined) {
    return undefined;
  }

  if (needsWait && options.wait !== true) {
    throw new UsageError('--timeout only applies with --wait.');
  }

  let seconds: number;

  try {
    seconds = parseDuration(options.timeout);
  } catch (error) {
    throw new UsageError(`--timeout: ${(error as Error).message}`);
  }

  if (seconds <= 0) {
    throw new UsageError('--timeout must be longer than zero.');
  }

  return seconds;
}

/**
 * Follows a job to its end, says how it ended, prints it with `--json`, and
 * leaves with the exit code of its outcome: 0, 4 (finished with errors) or 3 (failed).
 */
export async function waitAndReport(
  context: Context,
  session: Session,
  job: Job,
  options: { timeoutSeconds: number | undefined; label: string; json: boolean; print?: (ended: Job) => unknown },
): Promise<void> {
  const ended = await followJob(context, session, job, { timeoutSeconds: options.timeoutSeconds, label: options.label });

  reportFinished(context, ended, options.label);

  if (options.json) {
    context.output.json(options.print ? options.print(ended) : ended);
  }

  const code = exitCodeForJob(ended);

  if (code !== ExitCode.Ok) {
    throw new ExitSilently(code);
  }
}
