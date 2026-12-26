# Paseo Cockpit

Multi-harness session cockpit plugin for [Paseo](https://paseo.sh) covering `claude`, `codex`, `opencode`, and `antigravity`. It provides a full-screen dashboard, a sidebar status header row, an optional full-height sidebar view with a one-tap `Workspaces` toggle, batch session actions, official account quota displays, login file metadata checks, harness config sizes, and quota-recovery resume scheduling.

![Cockpit dashboard](assets/dashboard-en.png)

## Requirements

- Paseo `>=0.22.1`
- Client UI: desktop, web, iOS, and Android
- Daemon features: tested on Linux and macOS (Windows `.cmd` shims are not officially tested)

## Installation

Install from the Paseo plugin registry once published:

```bash
paseo plugin add sixsevenappslab/cockpit
```

Or install directly from GitHub:

```bash
paseo plugin add git:sixsevenappslab/paseo-cockpit
```

After installation, open **Settings → Plugins → Cockpit** to configure language (`Auto`, `English`, or `Español`), continue prompt, custom shortcuts, and opt-in privacy switches. All privacy-sensitive integrations (`AI session briefs`, `Read Claude Code transcripts`, and `Enable local token usage snapshot`) default to off. See [OVERVIEW.md](OVERVIEW.md) (or [OVERVIEW.es.md](OVERVIEW.es.md)) for full data-access disclosures and limits.

## Optional daemon environment variables

| Variable | Purpose |
| --- | --- |
| `COCKPIT_USAGE_SCRIPT` | Path to an optional local Python usage snapshot generator. Required before the Settings toggle can be enabled. |
| `COCKPIT_PYTHON` | Python interpreter override for `COCKPIT_USAGE_SCRIPT` (default: `python3`). |
| `COCKPIT_HARNESS_ROOT` | Optional unified root directory for harness instructions, skills, and hooks. |
| `ABLIT_KEY` | Optional API key for the `abliteration.ai` credit balance usage source (added as an account when it differs from OpenCode's `auth.json`). |
| `PASEO_HOME` | Override Paseo daemon home directory (default: `~/.paseo`). |
| `PASEO_CLI` | Override path to the `paseo` CLI executable. |
| `XDG_STATE_HOME` | Override local plugin state directory (default: `~/.local/state`). |
| `XDG_CONFIG_HOME` | Override user config directory (default: `~/.config`). |

## Local development

```bash
npm ci --ignore-scripts --no-audit --no-fund
npm run typecheck
npm test
paseo plugin install /absolute/path/to/paseo-cockpit
paseo plugin reload cockpit
```

## License

[MIT](LICENSE)
