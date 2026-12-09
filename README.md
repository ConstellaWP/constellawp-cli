# ConstellaWP CLI

`constellawp` (or its short name `cswp`) works with your [ConstellaWP](https://constellawp.com) sites from the terminal: the state of the fleet, pending updates, backups, jobs and known vulnerabilities. It starts backups and updates and follows them to their end, so a deployment script can stop when a backup fails. Every command that reads has `--json`, for scripts and for AI agents that run commands.

## Install

With npm (Node.js 22.12 or later):

```sh
npm install --global constellawp
```

With Homebrew:

```sh
brew install constellawp/tap/constellawp
```

Either way you get two commands that do the same thing: `constellawp` and `cswp`.

<details>
<summary>From source</summary>

```sh
git clone https://github.com/ConstellaWP/constellawp-cli.git
cd constellawp-cli
npm ci
npm install --global "./$(npm pack --silent | tail -n 1)"
```

`npm pack` builds the package before packing it. To remove it: `npm uninstall --global constellawp`.

</details>

## Log in

```sh
constellawp auth login
```

In a terminal, this opens the API tokens page of ConstellaWP (Settings → API tokens) in your browser. Create a token there, copy it, and paste it at the prompt; what you paste is masked. The CLI checks the token with ConstellaWP, then saves it.

Which preset to pick on that page:

| To… | Preset |
|---|---|
| Read: `status`, `sites`, `updates list`, `backups list`, `jobs`, `vulnerabilities` | Read only |
| Also take backups, run updates, retry jobs | Read and maintenance |
| Also download backup archives (`backups download`) | Custom (access), with "Backup downloads" ticked |

Actions (backups, updates, retries) need the Solo or Team plan; on Free, tokens read.

A token looks like `12|cwp_ca_…`. The CLI reads in it which ConstellaWP region issued it, and sends it to that region only (`https://ca.constellawp.com` today).

In a script, pipe the token in instead. The CLI never asks a question when its input is not a terminal:

```sh
constellawp auth login < token.txt
```

Check which account, organization and abilities the token has, or remove it from this computer:

```sh
constellawp auth status
constellawp auth logout
```

Logging out does not revoke the token: it keeps working until you revoke it in ConstellaWP, under Settings → API tokens.

### Where the token is kept

In `~/.config/constellawp/config.json` (or `$XDG_CONFIG_HOME/constellawp/config.json`), a file only your user can read (mode 0600). There is no `--token` option, so that a token never ends up in your shell history.

### Several accounts

Save each token under a profile name, then pick the profile with `--profile`:

```sh
constellawp auth login --profile agency-b
constellawp status --profile agency-b
```

Without `--profile`, commands use the profile named `default`.

### In CI and scripts

Set `CONSTELLAWP_TOKEN` and skip `auth login`. When it is set, it is used instead of any saved token.

## Commands

`<site>` is a site's ID, its domain, or a part of its name that matches one site only. When a part matches several sites, the command lists them and stops.

### The fleet

```sh
constellawp status                 # sites online and offline, pending updates, vulnerabilities, jobs
constellawp sites list             # every site, sorted by name
```

### Updates

```sh
constellawp updates list                          # the sites with updates waiting
constellawp updates list shop.example.com         # what waits on one site, and what blocks it
constellawp updates list --plugin woocommerce     # every site with this plugin, up to date or not
constellawp updates list --theme storefront
```

```sh
constellawp updates run shop.example.com --all
constellawp updates run shop.example.com --plugin woocommerce akismet --theme storefront
constellawp updates run shop.example.com --core --translations --backup --wait
```

**A full backup first, or not, is always your choice.** ConstellaWP requires it to be said, and the CLI never decides it for you:

- In a terminal, it asks, citing the last full backup: `Last full backup: 3 days ago. Take a backup first? [Y/n]`. The default is yes, except when the last full backup is less than an hour old: then it is no (`[y/N]`), for whoever updates plugins one at a time.
- In a script, it cannot ask: give `--backup` or `--no-backup`. Without either, the command stops with exit code 2 before sending anything.

With `--backup`, the update starts once the backup succeeds; if the backup fails, the update does not run.

### Backups

```sh
constellawp backups list shop.example.com
constellawp backups create shop.example.com --description "Before release 4.2" --wait
constellawp backups download shop.example.com --latest
constellawp backups download shop.example.com <backup-id> -o ~/Backups/
```

`backups download` takes the archive straight from your backup storage, through a link valid two hours; your API token is never sent there. The bytes go to `<file>.part` first. If the download stops (network, Ctrl-C), run the same command again: it resumes where it stopped. `--latest` is the newest full backup. The path of the saved file is printed on standard output.

### Jobs

Backups, updates, restores and inventory syncs are jobs.

```sh
constellawp jobs list                                    # the latest 20
constellawp jobs list --site shop.example.com --status failed --limit 100
constellawp jobs show <job-id>                           # progress, items, why it failed
constellawp jobs watch <job-id>                          # follow it until it ends
constellawp jobs retry <job-id> --wait                   # start a failed job again
```

### Vulnerabilities

```sh
constellawp vulnerabilities                              # open findings across the fleet
constellawp vulnerabilities shop.example.com --severity critical
constellawp vulnerabilities --status resolved --json
```

A vulnerability found on several sites is listed once, with a line per site and the link to its record. The notices its source's licence asks every display to show are printed once, at the end of the list; `--json` keeps them on each finding.

### Following a job: `--wait`

`backups create`, `updates run` and `jobs retry` start a job and return. With `--wait`, they follow it until it ends, at the pace ConstellaWP asks for, and exit with its outcome. `jobs watch` does the same for any job.

- `--timeout 30m` (or `90s`, `2h`, `1h30m`) stops following after that long, with exit code 124. The job goes on.
- Ctrl-C stops following, with exit code 130. The job goes on; follow it again with `jobs watch`.
- A dropped connection or a server error while following is retried, up to six times in a row.

## In scripts and CI

```sh
# Stop the deployment if the backup fails
constellawp backups create shop.example.com --description "Deploy $GIT_SHA" --wait --timeout 1h || exit 1

# Nightly updates, with a backup first, and the outcome in the log
constellawp updates run shop.example.com --all --backup --wait --json > update.json
```

- Each action is sent with an `Idempotency-Key`. If its answer is lost (no answer, a timeout, a gateway error), the CLI sends it again with the same key, and ConstellaWP runs it once.
- `updates run` with nothing to update exits 0 and, with `--json`, prints `{"job": null, "backup_job": null}`.

## Output

- Data goes to standard output; messages, progress and errors to standard error.
- `--json` on every command that reads prints the resources as the [ConstellaWP API](https://docs.constellawp.com/developers/api/) returns them. On a command that starts a job, it prints the API's answer, `{"job": …}` (and `"backup_job"` for an update), with the jobs as they ended when `--wait` is given.
- Colors and the progress line are on in a terminal only. Set `NO_COLOR` to turn colors off.

## Exit codes

| Code | Meaning | API error codes |
|---|---|---|
| 0 | Success. With `--wait`, the job succeeded | (`nothing_to_update` on `updates run`) |
| 1 | Error: no answer, a server error, something unexpected | |
| 2 | Wrong usage, or values the API refused | `validation_failed`, `backup_choice_required` |
| 3 | The job waited for failed | |
| 4 | The job waited for finished with errors on some items | |
| 5 | Not logged in, or the token was refused | `unauthenticated`, `token_expired` |
| 6 | Not allowed by the token, the role or the plan | `missing_ability`, `forbidden_role`, `email_unverified`, `plan_required`, `actions_disabled` |
| 7 | Not found: no such site, job or backup, or out of the token's reach | `not_found` |
| 8 | Not now: try again later | `site_busy`, `rate_limited`, `action_quota_reached`, `idempotency_in_progress` |
| 9 | Refused by the state of the site, the backup or the job | `site_read_only`, `site_inactive`, `site_unreachable`, `site_disconnected`, `no_backup_destination`, `agent_too_old`, `core_managed_by_host`, `job_not_retryable`, `dispatch_failed`, `backup_expired`, `backup_unavailable` |
| 124 | `--wait` or `jobs watch` reached `--timeout`; the job goes on | |
| 130 | Interrupted (Ctrl-C) | |

An error code the CLI does not know yet falls back on its HTTP status: 401 → 5, 403 → 6, 404 → 7, 409 and 422 → 9, 429 → 8.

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

`src/api/` is the API client. It has no dependency and imports nothing from the command-line code in `src/cli/`, so other ConstellaWP clients can reuse it (`import { ApiClient } from 'constellawp/api'`).

Releases: see [RELEASING.md](RELEASING.md).

## License

MIT
