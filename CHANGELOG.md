# Changelog

## Unreleased

- First version of the CLI: `login`, `logout`, `init`, `status`, `snippets`, `test` and `uninstall`.
- Lure types `dns` and `http_key`. Only the `local` environment writes a file; `ci`, `staging` and
  `production` print the block to paste by hand.
- Contract test pinning what the CLI sends to the API: never the content of your files.
