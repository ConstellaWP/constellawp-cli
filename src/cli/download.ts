/**
 * Downloading a backup archive, which can weigh several gigabytes.
 *
 * The archive comes from the storage the backup was written to, through a
 * presigned link valid two hours: the API token is never sent there. The
 * bytes go to `<file>.part`, with `<file>.part.json` saying which backup they
 * belong to. A download that stops (network, Ctrl-C) resumes from there with
 * an HTTP Range request, on the next attempt or the next run of the command.
 * The file gets its final name only once every byte is in.
 */

import { createWriteStream, existsSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { DownloadUrl } from '../api/types.js';

/** Attempts in one run after the connection dropped or the link expired. */
const MAX_ATTEMPTS = 6;

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

export interface DownloadOptions {
  /** The backup the bytes belong to: a `.part` from another backup starts over. */
  backupId: string;
  /** Where the archive goes once complete. */
  path: string;
  /** A fresh presigned link, asked for each time the previous one is refused. */
  link: () => Promise<DownloadUrl>;
  /** Called as bytes arrive, with the total when known. */
  onProgress?: (received: number, total: number | null) => void;
  /** Called when an attempt fails and the next one resumes. */
  onRetry?: (message: string) => void;
  signal?: AbortSignal;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

export interface DownloadResult {
  path: string;
  bytes: number;
  /** Bytes already there from an earlier run, not downloaded again. */
  resumedFrom: number;
}

export class DownloadError extends Error {
  override name = 'DownloadError';

  constructor(
    message: string,
    /** Bytes kept in the `.part` file for the next run. */
    readonly kept: number,
  ) {
    super(message);
  }
}

interface PartInfo {
  backup_id: string;
  size_bytes: number | null;
}

export function partPath(path: string): string {
  return `${path}.part`;
}

/** The archive's own name, from the link (`response-content-disposition`, then the path). */
export function fileNameFromLink(link: string): string | undefined {
  let url: URL;

  try {
    url = new URL(link);
  } catch {
    return undefined;
  }

  const disposition = url.searchParams.get('response-content-disposition') ?? '';
  const quoted = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(disposition)?.[1];
  const fromPath = decodeURIComponent(url.pathname.split('/').filter(Boolean).at(-1) ?? '');

  for (const candidate of [quoted, fromPath]) {
    const name = safeFileName(candidate);

    if (name !== undefined && /\.[a-z0-9]{2,5}(\.[a-z0-9]{2,4})?$/i.test(name)) {
      return name;
    }
  }

  return undefined;
}

/** A plain file name: no directory, no control characters, no leading dot. */
export function safeFileName(value: string | undefined): string | undefined {
  if (value === undefined) {
    return undefined;
  }

  const name = value
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .split(/[/\\]/)
    .at(-1)
    ?.replace(/^\.+/, '')
    .trim();

  return name === undefined || name === '' ? undefined : name;
}

/** Refuses a link that is neither https nor http on this computer. */
export function checkLink(link: string): URL {
  let url: URL;

  try {
    url = new URL(link);
  } catch {
    throw new DownloadError('The API sent a download link that is not a URL.', 0);
  }

  const loopback = LOOPBACK_HOSTS.has(url.hostname) || url.hostname.endsWith('.localhost');

  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) {
    throw new DownloadError(`The download link uses ${url.protocol} instead of https: it was not followed.`, 0);
  }

  return url;
}

/** Downloads the archive, resuming a `.part` left by an earlier run of the same backup. */
export async function downloadArchive(options: DownloadOptions): Promise<DownloadResult> {
  const doFetch = options.fetch ?? globalThis.fetch.bind(globalThis);
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const part = partPath(options.path);
  const info = `${part}.json`;

  let offset = keptBytes(part, info, options.backupId);
  const resumedFrom = offset;
  let link: DownloadUrl | undefined;
  let lastError = '';
  let complete = false;

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    if (options.signal?.aborted) {
      throw new DownloadError('Download stopped.', offset);
    }

    link ??= await options.link();
    const total = link.size_bytes;

    writeFileSync(info, `${JSON.stringify({ backup_id: options.backupId, size_bytes: total } satisfies PartInfo)}\n`, { mode: 0o600 });

    if (total !== null && offset === total) {
      complete = true;
      break;
    }

    if (total !== null && offset > total) {
      offset = restart(part);
    }

    const url = checkLink(link.url);
    let response: Response;

    try {
      // No Authorization header: the link carries its own signature, and the
      // storage is not ConstellaWP.
      response = await doFetch(url, {
        headers: offset > 0 ? { Range: `bytes=${offset}-` } : {},
        redirect: 'follow',
        signal: options.signal,
      });
    } catch (error) {
      if (options.signal?.aborted) {
        throw new DownloadError('Download stopped.', offset);
      }

      lastError = `the storage did not answer (${describe(error)})`;
      options.onRetry?.(`Download interrupted: ${lastError}. Resuming…`);
      await sleep(backoff(attempt));
      continue;
    }

    if (response.status === 416 && total !== null && offset === total) {
      await response.body?.cancel();
      complete = true;
      break;
    }

    if (response.status === 416) {
      await response.body?.cancel();
      offset = restart(part);
      lastError = 'the storage refused to resume';
      continue;
    }

    if (response.status === 401 || response.status === 403) {
      // The link expired, or the storage wants a fresh signature: ask for another.
      await response.body?.cancel();
      link = undefined;
      lastError = `the storage refused the link (HTTP ${response.status})`;
      options.onRetry?.(`The download link was refused (HTTP ${response.status}); asking for a new one…`);
      continue;
    }

    if (response.status !== 200 && response.status !== 206) {
      await response.body?.cancel();
      lastError = `the storage answered HTTP ${response.status}`;

      if (response.status >= 500) {
        options.onRetry?.(`Download interrupted: ${lastError}. Resuming…`);
        await sleep(backoff(attempt));
        continue;
      }

      throw new DownloadError(`The archive could not be downloaded: ${lastError}.`, offset);
    }

    if (response.status === 206) {
      const start = contentRangeStart(response.headers.get('content-range'));

      if (start !== offset) {
        await response.body?.cancel();
        offset = restart(part);
        lastError = 'the storage resumed at the wrong place';
        continue;
      }
    } else if (offset > 0) {
      // A full answer to a Range request: start over.
      offset = restart(part);
    }

    if (response.body === null) {
      throw new DownloadError('The storage answered without the archive.', offset);
    }

    const counted = offset;
    let received = counted;
    const counter = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        received += chunk.length;
        options.onProgress?.(received, total);
        callback(null, chunk);
      },
    });

    try {
      await pipeline(
        Readable.fromWeb(response.body as import('node:stream/web').ReadableStream<Uint8Array>),
        counter,
        createWriteStream(part, { flags: offset > 0 ? 'a' : 'w', mode: 0o600 }),
        { signal: options.signal },
      );
    } catch (error) {
      offset = sizeOf(part);

      if (options.signal?.aborted) {
        throw new DownloadError('Download stopped.', offset);
      }

      lastError = `the connection dropped (${describe(error)})`;
      options.onRetry?.(`Download interrupted: ${lastError}. Resuming…`);
      await sleep(backoff(attempt));
      continue;
    }

    offset = sizeOf(part);

    if (total === null || offset === total) {
      complete = true;
      break;
    }

    lastError = `the archive ended at ${offset} of ${total} bytes`;
    options.onRetry?.(`Download interrupted: ${lastError}. Resuming…`);
  }

  if (!complete) {
    throw new DownloadError(`The archive could not be downloaded: ${lastError || 'too many attempts'}.`, offset);
  }

  renameSync(part, options.path);
  rmSync(info, { force: true });

  return { path: options.path, bytes: offset, resumedFrom };
}

/** Bytes of a `.part` that belong to this backup; any other is removed. */
function keptBytes(part: string, info: string, backupId: string): number {
  if (!existsSync(part)) {
    rmSync(info, { force: true });
    return 0;
  }

  let saved: Partial<PartInfo> | undefined;

  try {
    saved = JSON.parse(readFileSync(info, 'utf8')) as Partial<PartInfo>;
  } catch {
    saved = undefined;
  }

  if (saved?.backup_id !== backupId) {
    rmSync(part, { force: true });
    rmSync(info, { force: true });
    return 0;
  }

  return sizeOf(part);
}

function restart(part: string): number {
  rmSync(part, { force: true });
  return 0;
}

function sizeOf(path: string): number {
  try {
    return statSync(path).size;
  } catch {
    return 0;
  }
}

function contentRangeStart(header: string | null): number | undefined {
  const match = /^bytes (\d+)-\d+\/(?:\d+|\*)$/i.exec(header?.trim() ?? '');
  return match ? Number(match[1]) : undefined;
}

function backoff(attempt: number): number {
  return Math.min(2 ** (attempt - 1), 15) * 1000;
}

function describe(error: unknown): string {
  const cause = (error as { cause?: { code?: unknown } } | undefined)?.cause;

  if (typeof cause?.code === 'string') {
    return cause.code;
  }

  return error instanceof Error ? error.message : String(error);
}
