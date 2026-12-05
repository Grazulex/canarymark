# CanaryMark CLI

`canarymark` places decoy secrets (canary tokens) in your `.env` files and tells you when someone
uses them.

> **Run it on your workstation, never on a server.** The CLI is a developer tool: it is not meant
> to be installed on staging or production machines. For those environments it only prints the
> block of decoy variables, which you paste by hand.

## Install

Requires Node.js 22.12 or later.

```sh
npm install -g @grazulex/canarymark
```

## Usage

```sh
export CANARYMARK_API_URL=https://your-canarymark-api.example
canarymark login            # prompts for your API token (masked)
canarymark login --token <token>
canarymark logout
```

The token is stored in `~/.config/canarymark/credentials` (mode 0600, `XDG_CONFIG_HOME` respected).

## License

MIT
