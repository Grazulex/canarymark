# Security

## Reporting a vulnerability

Please report vulnerabilities privately through GitHub's "Report a vulnerability" button on the
Security tab of this repository. Do not open a public issue.

## Supply chain

- Runtime dependencies are limited to `commander`, `@inquirer/prompts` and `chalk`, pinned to exact
  versions (`save-exact=true` in `.npmrc`).
- `.npmrc` sets `min-release-age=7`: npm refuses package versions published less than 7 days ago.
  This option needs a recent npm (11.10 or later); it was confirmed recognized by
  `npm config get min-release-age`. On an older npm it is silently ignored, so check by hand that
  any newly added version is at least 7 days old.
- Local files (the API token) are stored with mode 0600 under `~/.config/canarymark/`.

## What the CLI sends

The CLI never sends the content of your `.env` or any variable name or value taken from it. The
exact list of what each command sends is in the README, and `tests/contract.test.ts` enforces it.
A change that adds a field must be an explicit, reviewed decision. The CLI is meant to run on a
developer workstation, never on a server.

## Release

Packages are published from GitHub Actions with npm trusted publishing (OIDC) and provenance; no
long-lived npm token exists. Actions are pinned to full commit SHAs. Trusted publishing and the
GitHub environment `npm` (restricted to `v*` tags) must be configured on npm and GitHub before the
first release.
