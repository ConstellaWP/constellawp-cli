# Releasing

A release is a version tag pushed to GitHub. The [Publish](.github/workflows/publish.yml) workflow tests the package and **stages** it on npm by trusted publishing; it goes live only once a maintainer approves it with two-factor authentication. The Homebrew formula follows from the version on npm.

Nothing in this repository holds an npm token, and none should ever be added.

## Once, before the first release

These belong to the owner of the npm account and of the GitHub organization.

1. **Reserve the names on npm**, from your own account with two-factor authentication, by publishing placeholders by hand (a name is only reserved by publishing):
   - `constellawp` at version `0.0.0`, with a README;
   - `cswp` at version `0.0.0`, whose README says to install `constellawp`;
   - the `@constellawp` organization, on npmjs.com.
2. **Declare the trusted publisher** on npmjs.com, in the settings of the `constellawp` package (Trusted publishing → GitHub Actions):
   - Organization or user: `ConstellaWP`
   - Repository: `constellawp-cli`
   - Workflow filename: `publish.yml`
   - Environment name: `npm`
   - Allowed actions: staged publishing is always allowed; leave direct `npm publish` off.
3. **Then** turn off token publishing for the package (Settings → Publishing access → "Require two-factor authentication and disallow tokens").
4. **On GitHub**, create the `npm` environment (Settings → Environments) and, if you want a second approval before the workflow even runs, add yourself as a required reviewer. Restrict it to tags matching `v*`. Protect the `v*` tags and the `main` branch.
5. **Make the repository public.** npm attaches provenance (which commit and which workflow built the package) only to packages published from a public repository.
6. **Pick the Homebrew tap**: a public repository named `homebrew-tap` under the account of your choice. The README says `brew install constellawp/tap/constellawp`, which assumes `github.com/ConstellaWP/homebrew-tap`; change it if the tap lives elsewhere.

## Each release

1. On `main`, with CI green, set the version and tag it:

   ```sh
   npm version 0.1.0 -m "Release %s"   # updates package.json and package-lock.json, commits, tags v0.1.0
   git push origin main v0.1.0
   ```

   A pre-release (`0.2.0-beta.1`) is staged under the `next` dist-tag, never `latest`.

2. The Publish workflow checks that the tag matches `package.json`, runs the tests, installs the packed package globally, then runs `npm stage publish`. Its summary says what to do next.

3. **Approve** the staged version, with two-factor authentication:
   - on npmjs.com: the `constellawp` package, Staged Packages, Approve; or
   - in a terminal: `npm stage list constellawp`, then `npm stage approve <stage-id>`.

   `npm stage download <stage-id>` fetches the tarball if you want to look inside first. `npm stage reject <stage-id>` drops it.

4. **Check** the published package: `npm view constellawp@0.1.0`, and `npm audit signatures` in a project that depends on it.

5. **Update the Homebrew formula** and copy it to the tap:

   ```sh
   node scripts/update-formula.mjs 0.1.0
   cp packaging/homebrew/constellawp.rb ../homebrew-tap/Formula/constellawp.rb
   ```

   The script downloads the archive from registry.npmjs.org, checks it against the registry's integrity hash, and writes its URL and SHA-256 into the formula. Commit the formula here and in the tap, then check it from the tap: `brew install constellawp/tap/constellawp && brew test constellawp`.

## Why staged

Trusted publishing removes the stolen-token risk, but on its own anyone who can push a tag or change the workflow could publish. Staging leaves the last step to a person with the npm account's second factor, as the study of 2026-12-08 (§ 8.5) asks.
