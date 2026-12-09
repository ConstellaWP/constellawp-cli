import { CliError, ExitCode } from './errors.js';
import type { OutputStream } from './output.js';

export interface SecretInput {
  isTTY?: boolean;
  isRaw?: boolean;
  setRawMode?(mode: boolean): unknown;
  setEncoding(encoding: BufferEncoding): unknown;
  on(event: 'data', listener: (chunk: string) => void): unknown;
  removeListener(event: 'data', listener: (chunk: string) => void): unknown;
  resume(): unknown;
  pause(): unknown;
}

/**
 * Reads a secret from the terminal without showing it: each character
 * echoes as "*". Enter ends, Ctrl-C cancels, Backspace and Ctrl-U edit.
 */
export function readSecret(question: string, input: SecretInput, output: OutputStream): Promise<string> {
  return new Promise((resolve, reject) => {
    const wasRaw = input.isRaw === true;
    let value = '';

    const finish = (error?: CliError) => {
      input.removeListener('data', onData);
      input.setRawMode?.(wasRaw);
      input.pause();
      output.write('\n');

      if (error) {
        reject(error);
      } else {
        resolve(value);
      }
    };

    const onData = (chunk: string) => {
      // Arrow keys and other escape sequences are not part of a token.
      const text = chunk.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/\u001b./g, '');

      for (const character of text) {
        switch (character) {
          case '\r':
          case '\n':
            finish();
            return;
          case '\u0003': // Ctrl-C
            finish(new CliError('Cancelled.', ExitCode.Interrupted));
            return;
          case '\u0004': // Ctrl-D
            finish(value === '' ? new CliError('Cancelled.', ExitCode.Interrupted) : undefined);
            return;
          case '\u007f': // Backspace
          case '\b':
            if (value !== '') {
              value = value.slice(0, -1);
              output.write('\b \b');
            }
            break;
          case '\u0015': // Ctrl-U
            output.write('\b \b'.repeat(value.length));
            value = '';
            break;
          default:
            if (character >= ' ') {
              value += character;
              output.write('*');
            }
        }
      }
    };

    output.write(question);
    input.setRawMode?.(true);
    input.setEncoding('utf8');
    input.on('data', onData);
    input.resume();
  });
}

/** Everything piped on standard input. */
export async function readAll(input: AsyncIterable<string | Buffer>): Promise<string> {
  const chunks: Buffer[] = [];

  for await (const chunk of input) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
  }

  return Buffer.concat(chunks).toString('utf8');
}

/**
 * Asks a yes or no question on a terminal, `[Y/n]` or `[y/N]` after it.
 * An empty answer takes the default; anything else asks again. Ctrl-C and
 * Ctrl-D cancel (exit code 130).
 */
export async function askYesNo(
  question: string,
  defaultYes: boolean,
  input: NodeJS.ReadableStream,
  output: NodeJS.WritableStream,
): Promise<boolean> {
  const { createInterface } = await import('node:readline');
  const lines = createInterface({ input, output, terminal: (input as { isTTY?: boolean }).isTTY === true });
  const suffix = defaultYes ? '[Y/n]' : '[y/N]';

  try {
    return await new Promise<boolean>((resolve, reject) => {
      const cancel = () => reject(new CliError('Cancelled: nothing was started.', ExitCode.Interrupted));
      const ask = () => {
        lines.question(`${question} ${suffix} `, (answer) => {
          const value = answer.trim().toLowerCase();

          if (value === '') {
            resolve(defaultYes);
          } else if (value === 'y' || value === 'yes') {
            resolve(true);
          } else if (value === 'n' || value === 'no') {
            resolve(false);
          } else {
            output.write('Answer y (yes) or n (no).\n');
            ask();
          }
        });
      };

      lines.once('SIGINT', () => {
        output.write('\n');
        cancel();
      });
      lines.once('close', cancel);
      ask();
    });
  } finally {
    lines.removeAllListeners('close');
    lines.close();
  }
}
