# ConstellaWP CLI

`constellawp` (or its short name `cswp`) works with your [ConstellaWP](https://constellawp.com) sites from the terminal: list your sites and their backups, in a table for you or in JSON for scripts.

This is an early version. It covers what the ConstellaWP API offers today, which is read-only. It is not on npm yet: install it from source.

## Requirements

- Node.js 22.12 or later
- A ConstellaWP account and an API token

## Install from source

```sh
git clone https://github.com/ConstellaWP/constellawp-cli.git
cd constellawp-cli
npm ci
npm pack
npm install --global ./constellawp-0.0.0.tgz
```

`npm pack` builds the package before packing it. The install adds two commands that do the same thing: `constellawp` and `cswp`.

```sh
constellawp --help
cswp --version
```

To remove it: `npm uninstall --global constellawp`.

## Log in

```sh
constellawp auth login
```

In a terminal, this opens the API tokens page of ConstellaWP (Settings → Security) in your browser. Create a token there, copy it, and paste it at the prompt; what you paste is masked. The CLI checks the token with ConstellaWP, then saves it.

A token looks like `12|cwp_…`. The CLI reads in it which ConstellaWP region issued it, and sends it to that region only (`https://ca.constellawp.com` today).

In a script, pipe the token in instead. The command never asks a question when its input is not a terminal:

```sh
constellawp auth login < token.txt
```

Check which account and organization the token belongs to:

```sh
constellawp auth status
```

Remove the saved token from this computer:

```sh
constellawp auth logout
```

Logging out does not revoke the token: it keeps working until you revoke it in ConstellaWP, under Settings → Security.

### Where the token is kept

In `~/.config/constellawp/config.json` (or `$XDG_CONFIG_HOME/constellawp/config.json`), a file only your user can read (mode 0600). There is no `--token` option, so that a token never ends up in your shell history.

### Several accounts

Save each token under a profile name, then pick the profile with `--profile`:

```sh
constellawp auth login --profile agency-b
constellawp sites list --profile agency-b
```

Without `--profile`, commands use the profile named `default`.

### In CI and scripts

Set `CONSTELLAWP_TOKEN` and skip `auth login`. When it is set, it is used instead of any saved token.

```sh
CONSTELLAWP_TOKEN="$CONSTELLAWP_TOKEN" constellawp sites list --json
```

## Commands

### `sites list`

Every site of your organization, sorted by name.

```sh
constellawp sites list
constellawp sites list --json
```

### `backups list <site>`

The backups of a site, newest first.

```sh
constellawp backups list shop.example.com
constellawp backups list "Example Shop" --json
```

`<site>` is the site's ID, its domain, or a part of its name that matches one site only. When a part matches several sites, the command lists them and stops.

### `auth login`, `auth status`, `auth logout`

See [Log in](#log-in).

## Output

- Data goes to standard output, messages and errors to standard error.
- `--json` on every command that reads prints the resources as the [ConstellaWP API](https://docs.constellawp.com/developers/api-tokens/) returns them.
- Colors are on in a terminal only. Set `NO_COLOR` to turn them off.

## Exit codes

| Code | Meaning |
|---|---|
| 0 | Success |
| 1 | Error: not logged in, token refused, site not found, network error… |
| 2 | Wrong usage: unknown command or option, missing argument, nothing to read on standard input |
| 3 | A job the command waited for failed |
| 4 | A job the command waited for finished with errors |

Codes 3 and 4 are reserved for the commands that start and follow jobs, which arrive with the next versions of the API.

## Environment

| Variable | Use |
|---|---|
| `CONSTELLAWP_TOKEN` | A token to use instead of the saved one |
| `CONSTELLAWP_API_URL` | The API address, for a development instance only, such as `http://localhost:8000`. HTTPS is required except on localhost |
| `XDG_CONFIG_HOME` | Where `constellawp/config.json` is kept (default `~/.config`) |
| `NO_COLOR` | Turns colors off |

## Development

```sh
npm ci
npm run build    # compiles src/ to dist/
npm test         # compiles src/ and test/, runs node:test against a local mock API
```

`src/api/` is the API client. It has no dependency and imports nothing from the command-line code in `src/cli/`, so other ConstellaWP clients can reuse it.

## License

MIT
