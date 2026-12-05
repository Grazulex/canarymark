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
