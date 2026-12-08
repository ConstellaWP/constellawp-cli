/**
 * Data goes to stdout, messages to stderr. Colour only on a terminal, and
 * never with NO_COLOR (https://no-color.org) or TERM=dumb.
 */

export interface OutputStream {
  write(text: string): unknown;
  isTTY?: boolean;
}

export type Environment = Record<string, string | undefined>;

export function colorEnabled(stream: OutputStream, env: Environment): boolean {
  if (stream.isTTY !== true) {
    return false;
  }

  if (env.NO_COLOR !== undefined && env.NO_COLOR !== '') {
    return false;
  }

  return env.TERM !== 'dumb';
}

export interface Painter {
  bold(text: string): string;
  dim(text: string): string;
  red(text: string): string;
  green(text: string): string;
  yellow(text: string): string;
  cyan(text: string): string;
}

export function painter(enabled: boolean): Painter {
  const wrap = (open: number, close: number) => (text: string) =>
    enabled && text !== '' ? `\u001b[${open}m${text}\u001b[${close}m` : text;

  return {
    bold: wrap(1, 22),
    dim: wrap(2, 22),
    red: wrap(31, 39),
    green: wrap(32, 39),
    yellow: wrap(33, 39),
    cyan: wrap(36, 39),
  };
}

/** Removes control characters, so that text from the API cannot drive the terminal. */
export function clean(text: string): string {
  return text.replace(/[\u0000-\u001f\u007f-\u009f]/g, '');
}

export interface Column<T> {
  header: string;
  value(row: T): string;
  color?(row: T, painter: Painter): ((text: string) => string) | undefined;
}

/** A left-aligned table, two spaces between columns, header in capitals. */
export function renderTable<T>(columns: Column<T>[], rows: T[], paint: Painter): string {
  const cells = rows.map((row) => columns.map((column) => clean(column.value(row))));
  const widths = columns.map((column, index) =>
    Math.max(column.header.length, ...cells.map((line) => (line[index] ?? '').length)),
  );

  const line = (values: string[], colorize: (text: string, index: number) => string) =>
    values
      .map((value, index) => {
        const last = index === values.length - 1;
        const padded = last ? value : value.padEnd(widths[index] ?? 0);
        return colorize(padded, index);
      })
      .join('  ')
      .trimEnd();

  const header = line(
    columns.map((column) => column.header.toUpperCase()),
    (text) => paint.bold(text),
  );

  const body = rows.map((row, rowIndex) =>
    line(cells[rowIndex] ?? [], (text, index) => {
      const color = columns[index]?.color?.(row, paint);
      return color ? color(text) : text;
    }),
  );

  return [header, ...body].join('\n');
}

export class Output {
  /** Colours for what goes to stdout. */
  readonly paint: Painter;
  /** Colours for what goes to stderr. */
  readonly paintErr: Painter;

  constructor(
    readonly stdout: OutputStream,
    readonly stderr: OutputStream,
    env: Environment,
  ) {
    this.paint = painter(colorEnabled(stdout, env));
    this.paintErr = painter(colorEnabled(stderr, env));
  }

  /** A line of data. */
  data(text: string): void {
    this.stdout.write(`${text}\n`);
  }

  json(value: unknown): void {
    this.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
  }

  table<T>(columns: Column<T>[], rows: T[]): void {
    this.data(renderTable(columns, rows, this.paint));
  }

  /** A message for the person at the terminal. */
  info(text: string): void {
    this.stderr.write(`${text}\n`);
  }

  success(text: string): void {
    this.stderr.write(`${this.paintErr.green('✓')} ${text}\n`);
  }

  warn(text: string): void {
    this.stderr.write(`${this.paintErr.yellow('Warning:')} ${text}\n`);
  }

  error(text: string, hint?: string): void {
    this.stderr.write(`${this.paintErr.red('Error:')} ${text}\n`);

    if (hint !== undefined && hint !== '') {
      this.stderr.write(`${this.paintErr.dim(hint)}\n`);
    }
  }
}
