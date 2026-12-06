# Changelog

## 0.1.0-beta.1 (2026-12-06)

- The API URL defaults to `https://canarymark.dev`; `CANARYMARK_API_URL` still overrides it.
- First beta, handed out as an archive (not published on npm).

## 0.0.0

- First version of the CLI: `login`, `logout`, `init`, `status`, `snippets`, `test` and `uninstall`.
- Lure types `dns` and `http_key`. Only the `local` environment writes a file; `ci`, `staging` and
  `production` print the block to paste by hand.
- Contract test pinning what the CLI sends to the API: never the content of your files.
