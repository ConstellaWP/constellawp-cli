# Releasing

A release is a version tag pushed to GitHub. The [Publish](.github/workflows/publish.yml) workflow tests the package and **stages** it on npm by trusted publishing; it goes live only once a maintainer approves it with two-factor authentication. The Homebrew formula follows from the version on npm.

Nothing in this repository holds an npm token, and none should ever be added.

## Once, before the first release

These belong to the owner of the npm account and of the GitHub organization.

1. **The names on npm.**
   - `constellawp` is reserved: a placeholder `0.0.0` (a README, no code) was published by hand from the `damiengorin` account on 2026-12-09. A trusted publisher can only be added to a package that exists.
   - `cswp` **cannot be published**, by anyone: npm refuses the name as too similar to existing packages (`css`, `csv`, `swr`…). The `cswp` command comes from the `constellawp` package's `bin`, so it works after `npm install -g constellawp`. Never document `npm install -g cswp` or `npx cswp`: only `constellawp` installs.
   - Create the `@constellawp` organization on npmjs.com (free plan, public packages), so the scope is ours. Do not name a user account `constellawp`: a user's name is its scope, and it would take `@constellawp`.
2. **On GitHub**, create the `npm` environment (Settings → Environments) and, if you want a second approval before the workflow even runs, add yourself as a required reviewer. Restrict it to tags matching `v*`. Protect the `v*` tags and the `main` branch.
3. **Make the repository public.** npm attaches provenance (which commit and which workflow built the package) only to packages published from a public repository.
4. **Pick the Homebrew tap**: a public repository named `homebrew-tap` under the account of your choice. The README says `brew install constellawp/tap/constellawp`, which assumes `github.com/ConstellaWP/homebrew-tap`; change it if the tap lives elsewhere.

## The day of the first release

5. **Declare the trusted publisher** on npmjs.com, in the settings of the `constellawp` package (Trusted publishing → GitHub Actions), **only when you are ready to tag**:
   - Organization or user: `ConstellaWP`
   - Repository: `constellawp-cli`
   - Workflow filename: `publish.yml`
   - Environment name: `npm`
   - Allowed actions: staged publishing is always allowed; leave direct `npm publish` off.

   A new trusted publisher configuration **expires if it has not published within 2 days**. It can then no longer be used or edited: delete it, create a new one, and publish within 2 days.
6. Release `0.1.0` as below, and approve it.
7. **Then** turn off token publishing for the package (Settings → Publishing access → "Require two-factor authentication and disallow tokens"). The trusted publisher keeps working: it does not use tokens.

## Each release

1. Set the version and tag it, with CI green.

   If `main` accepts direct pushes:

   ```sh
   npm version 0.1.0 -m "Release %s"   # updates package.json and package-lock.json, commits, tags v0.1.0
   git push origin main v0.1.0
   ```

   If `main` is protected, the version goes through a pull request, and the tag is set on `main` once it is merged:

   ```sh
   git switch -c release/0.1.0 origin/main
   npm version 0.1.0 --no-git-tag-version   # package.json and package-lock.json only
   git commit -am "Release 0.1.0"
   git push origin release/0.1.0             # open the pull request, merge it
   git fetch origin
   git tag v0.1.0 origin/main                # the merged commit, whose package.json says 0.1.0
   git push origin v0.1.0
   ```

   The workflow refuses a tag that does not match `package.json`.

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
