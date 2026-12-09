import { basename } from 'node:path';
import { Command, CommanderError } from 'commander';
import { ApiError } from '../api/client.js';
import { ConfigurationError } from '../api/host.js';
import { registerAuth } from './commands/auth.js';
import { registerBackups } from './commands/backups.js';
import { registerJobs } from './commands/jobs.js';
import { registerSites } from './commands/sites.js';
import { registerStatus } from './commands/status.js';
import { registerUpdates } from './commands/updates.js';
import { registerVulnerabilities } from './commands/vulnerabilities.js';
import { DEFAULT_PROFILE } from './config.js';
import { Context, type Io } from './context.js';
import { CliError, ExitCode, ExitSilently, exitCodeForApiError } from './errors.js';
import { clean } from './output.js';
import { VERSION } from './version.js';

const BINARIES = new Set(['constellawp', 'cswp']);

/** Runs the command line and returns the exit code; never calls `process.exit`. */
export async function main(argv: string[], io: Io): Promise<number> {
  const context = new Context(io, commandName(argv[1]));
  const program = buildProgram(context);

  try {
    await program.parseAsync(argv);
    return ExitCode.Ok;
  } catch (error) {
    return report(context, error);
  }
}

export function buildProgram(context: Context): Command {
  const { io, bin } = context;
  const errPaint = context.output.paintErr;

  // Settings first: subcommands inherit them when they are created.
  const program = new Command(bin)
    .description('ConstellaWP from the terminal: your WordPress sites, their updates, backups and jobs.')
    .version(VERSION, '-v, --version', 'print the version')
    .helpOption('-h, --help', 'show help for a command')
    .option('--profile <name>', 'use the token saved under this profile name', DEFAULT_PROFILE)
    .exitOverride()
    .configureHelp({ showGlobalOptions: true })
    .showHelpAfterError(`(run "${bin} --help" for usage)`)
    .configureOutput({
      writeOut: (text) => io.stdout.write(text),
      writeErr: (text) => io.stderr.write(text),
      outputError: (text, write) => write(errPaint.red(text)),
    })
    .addHelpText(
      'after',
      `
Environment:
  CONSTELLAWP_TOKEN    a token to use instead of the saved one, for scripts and CI
  CONSTELLAWP_API_URL  the API address, for a development instance only
  XDG_CONFIG_HOME      where constellawp/config.json is kept (default: ~/.config)
  NO_COLOR             turn colors off

Exit codes:
  0 success           1 error             2 wrong usage
  3 job failed        4 job finished with errors
  5 not logged in, or token refused       6 not allowed (token, role, plan)
  7 not found         8 busy or rate limited: try again later
  9 refused by the site's state           124 --timeout reached
  130 interrupted

Start with: ${bin} auth login`,
    );

  registerAuth(program, context);
  registerStatus(program, context);
  registerSites(program, context);
  registerUpdates(program, context);
  registerBackups(program, context);
  registerJobs(program, context);
  registerVulnerabilities(program, context);

  return program;
}

function report(context: Context, error: unknown): number {
  const { output } = context;

  if (error instanceof CommanderError) {
    // Commander has already printed the help, the version or the error.
    return error.exitCode === 0 ? ExitCode.Ok : ExitCode.Usage;
  }

  if (error instanceof ExitSilently) {
    return error.exitCode;
  }

  if (error instanceof CliError) {
    output.error(error.message, error.hint);
    return error.exitCode;
  }

  if (error instanceof ApiError) {
    output.error(clean(error.message));
    return exitCodeForApiError(error.status, error.code);
  }

  if (error instanceof ConfigurationError) {
    output.error(clean(error.message));
    return ExitCode.Error;
  }

  const message = error instanceof Error ? error.message : String(error);
  output.error(`Unexpected error: ${message}`, 'Please report it with the command you ran.');

  if (context.env.CONSTELLAWP_DEBUG && error instanceof Error && error.stack) {
    output.info(error.stack);
  }

  return ExitCode.Error;
}

function commandName(script: string | undefined): string {
  const name = basename(script ?? '').replace(/\.(c|m)?js$/, '');
  return BINARIES.has(name) ? name : 'constellawp';
}
