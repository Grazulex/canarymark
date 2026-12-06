# CanaryMark CLI

`canarymark` places decoy secrets (canary tokens) in your `.env` files and tells you when someone
uses them.

> **Run it on your workstation, never on a server.** The CLI is a developer tool: it is not meant
> to be installed on staging or production machines. For those environments it only prints the
> block of decoy variables, which you paste by hand.

## The concept in 60 seconds

1. Your `.env` is what an attacker wants. If it leaks, they try every secret in it.
2. `canarymark init` asks the CanaryMark API for a handful of **decoy variables** that look like
   ordinary settings (a service URL, an access key) and adds them to your `.env`. They are fake:
   nothing in your app uses them.
3. If someone uses a decoy, the request lands on a CanaryMark sensor and you get an alert within
   minutes.
4. `canarymark test` triggers the decoys yourself, so you can check the whole chain works.
5. `canarymark uninstall` removes the decoys and revokes them.

Names, comments and values of the decoys come from the API. The CLI picks, among the names the
API proposes, the first one that is not already in your file.

## Install

Requires Node.js 22.13 or later.

```sh
npm install -g ./grazulex-canarymark-0.1.0-beta.1.tgz   # beta: the archive you received
```

## Usage

```sh
# the API is https://canarymark.dev; CANARYMARK_API_URL overrides it (local or test server)
canarymark login            # prompts for your API token (masked)
canarymark login --token <token>
canarymark logout

canarymark init             # choose the environment and the decoy types, then writes or prints
canarymark status           # is the block in place, verified, last event
canarymark test             # trigger the decoys and wait for the sensors (--no-wait to skip)
canarymark snippets         # app token and optional code that reports hits on decoy routes
canarymark snippets --print-only  # print the snippets again without creating a new token
canarymark uninstall        # remove the block and revoke the decoys
canarymark uninstall --app <name>  # revoke by app name when the local state is lost
canarymark --version
```

Every command except `login` and `logout` takes `--env local|ci|staging|production` (`init` asks for
it when omitted). Decoy types: `dns` and `http_key`.

`status` and `test` exit with a non-zero code when something is wrong (block or variable missing,
decoy skipped), so they can run in a script. A command that would need to ask a question fails
cleanly when there is no terminal to ask it in.

`init` refuses when an install already exists for the project and environment, written or printed:
run `uninstall` first. `snippets` asks before replacing an existing app token, because the API
replaces it and the token already on your server stops working; `--print-only` prints the snippets
again with a placeholder instead of the token. For a printed install, run `test` with
`--env-file <copy of the server .env>`.

### When the block or the local state is lost

- **Block deleted or damaged in `.env`**: `canarymark uninstall` says so and asks whether to revoke
  the decoys anyway and forget the install. Your `.env` is not touched; only the empty keys the CLI
  added to `.env.example` are removed.
- **No local state** (`state.json` deleted, or the project moved to another folder):
  `canarymark uninstall --env <environment> --app <name>` looks the app up by name, shows how many
  decoys are active, and revokes them after confirmation. No file is touched. The lookup uses the
  API's find-or-create route: a misspelt name creates an empty app.

The token is stored in `~/.config/canarymark/credentials` (mode 0600, `XDG_CONFIG_HOME` respected).

## What the CLI sends

The promise is "never your secrets". The CLI never sends the content of your `.env`, nor any
variable name or value taken from it. Any field that is not in this table is forbidden, and
`tests/contract.test.ts` fails if a command sends anything else.

| Command | Sent to the API |
|---|---|
| `init` | App name, profile, environment, decoy types, then the variable names it chose for the decoys |
| `status` | App id, environment |
| `test` | App id, environment, then only calls to the sensors that carry **the decoy values** |
| `snippets` | App id, environment |
| `uninstall` | App id, environment |
| `uninstall --app` (no local state) | App name, then app id and environment |

The variable names sent by `init` are the ones the API itself proposed. Choosing among them is done
locally, so your list of variables never leaves your machine.

Kept on your machine, in `~/.config/canarymark/` (mode 0600): the API token, and `state.json`, which
holds app ids, header and footer lines of the block, variable names, decoy ids, and the SHA-256
fingerprint of each decoy value. `test` uses those fingerprints to refuse any value that is not the
decoy it installed, so a real secret under the same name is never sent. For the app token it keeps
the variable name, the date it was issued and the hits URL, never the token. It never holds a decoy
value.

## Environments

Only `local` writes a file (`.env`, and the empty keys in `.env.example`). `ci`, `staging` and
`production` always print the block. No option changes that, so a production decoy never ends up
on a workstation by accident. The `.env` must not be tracked by Git.

## Production

Keep the CLI on your workstation. Do not install it on a server: it would leave there `state.json`
(the names of the decoy variables) and your API token (which can revoke the decoys and read the
alerts), and an attacker who reaches the server would know which variables to avoid.

1. On your workstation, run `canarymark init --env production`. The block is printed, not written.
2. Paste the block by hand into the `.env` of the site, on the server.
3. For a Laravel app with a cached configuration, run `php artisan config:cache` again so the app
   sees the new variables.

The production install stays "declared" until it is verified: the CLI cannot read the server.
Before pasting, check that none of the printed variable names already exists in the server's
`.env`: the CLI cannot see it, so it cannot avoid those names for you.

### Decoy routes (Laravel)

`canarymark snippets` prints code to append to `routes/web.php` (fully qualified names, no `<?php`
and no `use` line, so it pastes safely after the existing ones), an entry for `config/services.php`
and lines for `robots.txt`. The decoy routes answer `GET` and `HEAD` only, so the CSRF check of the
`web` group never answers first. Some hosts block a path before Laravel sees it: for example the
nginx rules that Forge installs deny dotfiles, so `/.env.bak` never reaches the app there.

## Releasing

Releases are published by GitHub Actions on a `v*` tag, with npm trusted publishing (OIDC, no npm
token stored). Before the first release, configure it once: on npmjs.com add a trusted publisher
for this package (repository `Grazulex/canarymark`, workflow `publish.yml`, environment `npm`), and
on GitHub create the environment `npm` restricted to `v*` tags. The tag must match the version in
`package.json`.

## License

MIT
