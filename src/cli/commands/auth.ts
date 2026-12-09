import type { Command } from 'commander';
import { ApiError } from '../../api/client.js';
import {
  ConfigurationError,
  DEFAULT_REGION,
  maskToken,
  normalizeApiUrl,
  originForToken,
  parseToken,
  ROOT_DOMAIN,
} from '../../api/host.js';
import type { Me } from '../../api/types.js';
import { openInBrowser } from '../browser.js';
import { validateProfileName } from '../config.js';
import { TOKENS_PATH, type Context, type Credentials } from '../context.js';
import { CliError, ExitCode, UsageError } from '../errors.js';
import { clean } from '../output.js';
import { readAll, readSecret } from '../prompt.js';
import { openSession, type GlobalOptions, type ReadOptions } from './shared.js';

export function registerAuth(program: Command, context: Context): void {
  const auth = program.command('auth').description('Log in, log out and check which token is in use');

  auth
    .command('login')
    .description('Save an API token, after checking it with ConstellaWP')
    .option('--no-browser', 'do not open the API tokens page in the browser')
    .addHelpText(
      'after',
      `
In a terminal, the API tokens page opens in your browser and the token you
paste is masked. In a script, pipe the token in instead:

  ${context.bin} auth login < token.txt

The token is saved in ${context.store.path},
readable by you only. CONSTELLAWP_TOKEN, when set, is used instead of it.`,
    )
    .action(async (options: GlobalOptions & { browser: boolean }, command: Command) => {
      const { profile, browser } = command.optsWithGlobals<GlobalOptions & { browser: boolean }>();
      await login(context, validateProfileName(profile), browser);
    });

  auth
    .command('logout')
    .description('Remove the saved token of a profile from this computer')
    .action(async (_options: GlobalOptions, command: Command) => {
      const { profile } = command.optsWithGlobals<GlobalOptions>();
      logout(context, validateProfileName(profile));
    });

  auth
    .command('status')
    .description('Show which account and organization the token belongs to')
    .option('--json', 'print the result as JSON')
    .action(async (_options: ReadOptions, command: Command) => {
      const options = command.optsWithGlobals<ReadOptions>();
      await status(context, validateProfileName(options.profile), options.json === true);
    });
}

async function login(context: Context, profile: string, browser: boolean): Promise<void> {
  const { output, io } = context;
  const apiUrl = context.envApiUrl;
  let loginOrigin = `https://${DEFAULT_REGION}.${ROOT_DOMAIN}`;

  if (apiUrl !== undefined) {
    try {
      loginOrigin = normalizeApiUrl(apiUrl);
    } catch (error) {
      throw error instanceof ConfigurationError ? new CliError(`CONSTELLAWP_API_URL: ${error.message}`) : error;
    }
  }

  let token: string;

  if (io.stdin.isTTY === true) {
    const page = `${loginOrigin}${TOKENS_PATH}`;
    output.info(`Create an API token in ConstellaWP, under Settings → API tokens:\n  ${page}`);

    if (browser && io.stderr.isTTY === true && (await openInBrowser(page))) {
      output.info('The page is open in your browser.');
    }

    token = await readSecret('Paste the token: ', io.stdin, io.stderr);
  } else {
    token = await readAll(io.stdin);

    if (token.trim() === '') {
      throw new UsageError(
        'No token on standard input. It is not a terminal, so auth login cannot ask for one.',
        `Pipe the token in: ${context.bin} auth login < token.txt\nOr skip login in scripts and set CONSTELLAWP_TOKEN.`,
      );
    }
  }

  token = token.trim();

  if (token === '') {
    throw new UsageError('No token given.');
  }

  try {
    parseToken(token);
  } catch (error) {
    throw error instanceof ConfigurationError ? new CliError(error.message) : error;
  }

  const credentials: Credentials = { token, apiUrl, source: 'profile', profile };
  const client = context.client(credentials);
  let me: Me;

  try {
    me = await client.me();
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      throw new CliError(
        `${new URL(client.origin).host} refused this token: it does not exist, has expired or was revoked.`,
        ExitCode.Unauthenticated,
        `Copy it again from ${client.origin}${TOKENS_PATH}, or create a new one.`,
      );
    }

    throw error instanceof ApiError ? context.describeApiError(error, credentials, client.origin) : error;
  }

  context.store.setProfile(profile, {
    token,
    ...(apiUrl !== undefined ? { api_url: client.origin } : {}),
    user: { name: me.user.name, email: me.user.email, role: me.user.role },
    organization: { id: me.organization.id, name: me.organization.name },
    saved_at: new Date().toISOString(),
  });

  output.success(
    `Logged in to ${clean(me.organization.name)} as ${clean(me.user.name)} (${clean(me.user.email)}) on ${new URL(client.origin).host}.`,
  );
  output.info(`Token saved in ${context.store.path}${profile === 'default' ? '' : ` (profile "${profile}")`}.`);

  if (context.envToken !== undefined) {
    output.warn('CONSTELLAWP_TOKEN is set: commands use it instead of the saved token until you unset it.');
  }
}

function logout(context: Context, profile: string): void {
  const { output } = context;
  const removed = context.store.removeProfile(profile);

  if (removed === undefined) {
    output.info(
      profile === 'default' ? 'You are not logged in: there is no saved token to remove.' : `No saved token for the profile "${profile}".`,
    );
  } else {
    let origin = `https://${DEFAULT_REGION}.${ROOT_DOMAIN}`;

    try {
      origin = removed.api_url ?? originForToken(removed.token);
    } catch {
      // A malformed saved token: point to the default cell.
    }

    output.success(`Logged out: the token ${maskToken(removed.token)} is no longer saved on this computer.`);
    output.info(`It keeps working until you revoke it in ConstellaWP: ${origin}${TOKENS_PATH}`);
  }

  if (context.envToken !== undefined) {
    output.warn('CONSTELLAWP_TOKEN is still set in this environment.');
  }
}

async function status(context: Context, profile: string, json: boolean): Promise<void> {
  const session = openSession(context, profile);
  const me = await session.call((client) => client.me());
  const { credentials, client } = session;
  const host = new URL(client.origin).host;

  if (json) {
    context.output.json({
      host: client.origin,
      source: credentials.source === 'env' ? 'env' : 'config',
      profile: credentials.source === 'env' ? null : credentials.profile,
      token: maskToken(credentials.token),
      me,
    });
    return;
  }

  const { paint } = context.output;
  const source =
    credentials.source === 'env' ? 'from CONSTELLAWP_TOKEN' : `saved for the profile "${credentials.profile}"`;
  const rows: [string, string][] = [
    ['Account', `${clean(me.user.name)} <${clean(me.user.email)}>, ${clean(me.user.role)}`],
    ['Token', `${maskToken(credentials.token)}, ${source}`],
    ['Abilities', me.abilities.length > 0 ? me.abilities.map(clean).join(', ') : 'none'],
  ];

  if (me.token?.expires_at !== undefined) {
    rows.push(['Expires', me.token.expires_at === null ? 'never' : clean(me.token.expires_at)]);
  }

  context.output.data(`Logged in to ${paint.bold(clean(me.organization.name))} on ${host}`);

  for (const [label, value] of rows) {
    context.output.data(`  ${paint.dim(label.padEnd(10))}  ${value}`);
  }
}
