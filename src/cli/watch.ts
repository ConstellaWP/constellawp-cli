/**
 * Following a job to its end: `--wait`, `jobs watch`.
 *
 * The API says when to ask again (`poll_after_seconds`) and stops saying it
 * once the job is over. Progress goes to stderr: one line rewritten in place
 * on a terminal, a line per change otherwise, so that a CI log stays short.
 */

import { ApiError } from '../api/client.js';
import type { Job } from '../api/types.js';
import type { Context } from './context.js';
import { CliError, ExitCode, type ExitCodeValue } from './errors.js';
import { durationWords } from './format.js';
import { clean } from './output.js';
import type { Session } from './commands/shared.js';

const FINISHED = new Set(['success', 'warning', 'failed']);
/** Never ask more often than this, whatever the API says. */
const MIN_POLL_SECONDS = 1;
const MAX_POLL_SECONDS = 60;
/** When the API gives no delay for a job that is not over. */
const DEFAULT_POLL_SECONDS = 5;
/** Failed reads in a row (no answer, 5xx) before giving up on following. */
const MAX_FAILED_READS = 6;
const SPINNER = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];

export interface FollowOptions {
  /** Stop after this many seconds; the job goes on. No limit when undefined. */
  timeoutSeconds?: number;
  /** What the job is, for the messages: "Backup of Atelier Nord". */
  label?: string;
}

export function isFinished(job: Job): boolean {
  return job.poll_after_seconds === null || FINISHED.has(job.status);
}

/** 0 for success, 4 for a job that finished with errors, 3 for a failed one. */
export function exitCodeForJob(job: Job): ExitCodeValue {
  switch (job.status) {
    case 'success':
      return ExitCode.Ok;
    case 'warning':
      return ExitCode.JobFinishedWithErrors;
    case 'failed':
      return ExitCode.JobFailed;
    default:
      return ExitCode.Error;
  }
}

/** Asks for the job until it is over, and returns it as it ended. */
export async function followJob(context: Context, session: Session, start: Job, options: FollowOptions = {}): Promise<Job> {
  const label = options.label ?? describeJob(start);
  const deadline = options.timeoutSeconds === undefined ? undefined : Date.now() + options.timeoutSeconds * 1000;
  const view = new ProgressView(context, label);
  const controller = new AbortController();
  const unsubscribe = context.io.onInterrupt?.(() => controller.abort());
  let job = start;
  let failedReads = 0;

  try {
    if (!isFinished(job)) {
      view.show(job);
    }

    while (!isFinished(job)) {
      const wanted = job.poll_after_seconds ?? DEFAULT_POLL_SECONDS;
      let wait = Math.min(Math.max(wanted, MIN_POLL_SECONDS), MAX_POLL_SECONDS) * 1000;

      if (failedReads > 0) {
        wait = Math.min(2 ** failedReads, 30) * 1000;
      }

      if (deadline !== undefined) {
        if (Date.now() >= deadline) {
          throw timedOut(context, job, options.timeoutSeconds ?? 0);
        }

        wait = Math.min(wait, Math.max(deadline - Date.now(), 0));
      }

      await sleep(wait, controller.signal);

      try {
        job = await session.client.getJob(job.id, controller.signal);
        failedReads = 0;
        view.show(job);
      } catch (error) {
        if (controller.signal.aborted) {
          throw error;
        }

        if (error instanceof ApiError && transient(error) && failedReads < MAX_FAILED_READS) {
          failedReads += 1;
          view.note(`Could not read the job (${clean(error.message)}); trying again.`);
          continue;
        }

        if (error instanceof ApiError) {
          throw context.describeApiError(error, session.credentials, session.client.origin, {
            notFound: `The job ${job.id} is no longer there.`,
            ability: 'jobs:read',
          });
        }

        throw error;
      }
    }
  } catch (error) {
    view.stop();

    if (controller.signal.aborted) {
      throw new CliError(
        `Stopped following ${label.charAt(0).toLowerCase()}${label.slice(1)}. The job goes on in ConstellaWP.`,
        ExitCode.Interrupted,
        `Follow it again with: ${context.bin} jobs watch ${job.id}`,
      );
    }

    throw error;
  } finally {
    unsubscribe?.();
  }

  view.stop();

  return job;
}

/** One line for the end of a job, and the lines that say why it did not fully succeed. */
export function reportFinished(context: Context, job: Job, label = describeJob(job)): void {
  const { output } = context;
  const paint = output.paintErr;
  const took = job.duration ? ` in ${clean(job.duration)}` : '';
  const counts = itemCounts(job);

  switch (job.status) {
    case 'success':
      output.success(`${label} succeeded${took}${counts ? `: ${counts}` : ''}.`);
      break;
    case 'warning':
      output.info(`${paint.yellow('!')} ${label} finished with errors${took}${counts ? `: ${counts}` : ''}.`);
      break;
    case 'failed':
      output.info(`${paint.red('✗')} ${label} failed${took}${job.error ? `: ${clean(job.error)}` : '.'}`);
      break;
    default:
      output.info(`${label} is ${clean(job.status)}.`);
  }

  for (const [item, reason] of Object.entries(job.reasons ?? {})) {
    output.info(`  ${clean(item)}: ${clean(String(reason))}`);
  }

  if (job.status === 'warning' || job.status === 'failed') {
    output.info(paint.dim(`Details: ${clean(job.dashboard_url)}`));
  }
}

/** "Backup of Atelier Nord", "Update of plugins on Atelier Nord". */
export function describeJob(job: Job): string {
  const site = job.site_name ? clean(job.site_name) : 'the site';
  const what = clean(job.type_label || job.type);

  if (job.type === 'backup') {
    return `Backup of ${site}`;
  }

  return `${what} on ${site}`;
}

/** "3 updated, 1 failed, 2 blocked", or '' when the job counts nothing. */
export function itemCounts(job: Job): string {
  const parts: string[] = [];

  if (job.updated_count !== null && job.updated_count !== undefined) {
    parts.push(`${job.updated_count} updated`);
  }

  if (job.failed_count) {
    parts.push(`${job.failed_count} failed`);
  }

  if (job.blocked_count) {
    parts.push(`${job.blocked_count} blocked`);
  }

  return parts.join(', ');
}

/** "running, 45%, Uploading archive": what changes while a job runs. */
export function progressText(job: Job): string {
  const parts: string[] = [clean(job.status)];

  if (job.waiting_for_backup) {
    parts.push('waiting for the backup first');
  }

  if (job.progress !== null && job.progress !== undefined && job.status === 'running') {
    parts.push(`${job.progress}%`);
  }

  if (job.current_item) {
    parts.push(clean(job.current_item.name));
  } else if (job.progress_message) {
    parts.push(clean(job.progress_message));
  }

  return parts.join(', ');
}

function timedOut(context: Context, job: Job, seconds: number): CliError {
  return new CliError(
    `${describeJob(job)} is still ${clean(job.status)} after ${durationWords(seconds)}. The job goes on in ConstellaWP.`,
    ExitCode.Timeout,
    `Follow it again with: ${context.bin} jobs watch ${job.id}`,
  );
}

function transient(error: ApiError): boolean {
  return error.status === 0 ? error.code === 'timeout' || error.code === 'network_error' : error.status >= 500 || error.status === 429;
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }

    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);

    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };

    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Progress on stderr. On a terminal: a spinner line redrawn in place, with
 * the time spent. Elsewhere: a line each time the job's state changes.
 */
class ProgressView {
  readonly #context: Context;
  readonly #label: string;
  readonly #live: boolean;
  readonly #started = Date.now();
  #text = '';
  #frame = 0;
  #timer: ReturnType<typeof setInterval> | undefined;

  constructor(context: Context, label: string) {
    this.#context = context;
    this.#label = label;
    this.#live = context.io.stderr.isTTY === true;
  }

  show(job: Job): void {
    const text = progressText(job);

    if (this.#live) {
      this.#text = text;
      this.#draw();
      this.#timer ??= setInterval(() => this.#draw(), 120);
      this.#timer.unref?.();
      return;
    }

    if (text !== this.#text) {
      this.#text = text;
      this.#context.output.info(`${this.#label}: ${text}`);
    }
  }

  /** A message between two progress lines. */
  note(text: string): void {
    this.#clear();
    this.#context.output.info(this.#context.output.paintErr.dim(text));
    this.#draw();
  }

  stop(): void {
    if (this.#timer !== undefined) {
      clearInterval(this.#timer);
      this.#timer = undefined;
    }

    this.#clear();
  }

  #draw(): void {
    if (!this.#live || this.#text === '') {
      return;
    }

    const paint = this.#context.output.paintErr;
    const spinner = SPINNER[this.#frame % SPINNER.length] ?? '-';
    const elapsed = durationWords((Date.now() - this.#started) / 1000);
    const reported = (this.#context.io.stderr as { columns?: number }).columns;
    // A terminal that does not say its width reports 0.
    const columns = reported !== undefined && reported >= 20 ? reported : 100;
    const line = `${spinner} ${this.#label}: ${this.#text} (${elapsed})`;

    this.#frame += 1;
    this.#context.io.stderr.write(`\r\u001b[2K${paint.cyan(truncate(line, columns - 1))}`);
  }

  #clear(): void {
    if (this.#live && this.#text !== '') {
      this.#context.io.stderr.write('\r\u001b[2K');
    }
  }
}

function truncate(text: string, width: number): string {
  return text.length <= width ? text : `${text.slice(0, Math.max(width - 1, 0))}…`;
}
