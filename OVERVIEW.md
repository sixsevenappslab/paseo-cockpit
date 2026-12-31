Cockpit brings non-archived Paseo sessions and a unified per-harness status view (`claude`, `codex`, `opencode`, `antigravity`) into a full-screen page and an optional full-height sidebar view. Its sidebar summary card displays live counts across connected hosts for sessions needing attention, running sessions, sessions waiting for review, sessions awaiting a reply, and finished sessions, and opens Cockpit pre-filtered to the tapped state. Selecting **Settings → Sidebar → Sidebar view → Cockpit** replaces the sidebar workspace list with Cockpit at full vertical height and provides a toggle to switch back to Workspaces in one tap.

Each session row displays its model with the harness icon and, when supplied by the provider, the percentage of context used alongside total context capacity (for example, `39% · 1M` or `40% · 0.2M`). Context figures come from the existing Paseo snapshot and may lag during an active turn or drop after compaction. Missing values are shown as unavailable, never as zero. Reasoning level, mode, branch, pull request badge, and working directory appear when available.

## How it works

Tap a session row to open its conversation in Paseo, or select 1 to 30 sessions with checkboxes to reveal the Actions dropdown for sending a message, sending a continue prompt, running a custom shortcut, scheduling quota recovery, or archiving sessions together. The `/` button on each row opens its commands: your custom shortcuts, `/clear` (opens an empty session with the same workspace, model, and mode, then archives the current one) and `/exit` (archives it); both ask for confirmation. The Sessions list also includes sessions from other connected hosts, which can only be opened from here, plus a host filter. It also supports client-side text search, combinable filters (harness, state, project, agent type, and activity range), dismissible filter chips, and sorting by priority, recent activity, or context usage. Messages and shortcuts append a short informational Cockpit context block (session ID and name, last observed state, and selected action), except when the text is a slash command such as `/compact`, which is sent verbatim so the harness can run it; this grants no additional permissions and reflects the state before dispatch.

Before an action could interrupt a running turn or affect subagents, Cockpit explains the impact and asks for explicit confirmation. If session state changes after review, the action is rejected and must be reviewed again. An accepted message means Paseo accepted the request, not that the task completed.

Quota recovery ("Resume when quota returns") waits for a stopped session's official Paseo quota (`paseo usage`) and then sends the configured continue prompt with the Cockpit context block. It is offered only for sessions that are not running, not archived, and not waiting for permission, and only when an applicable quota window is exhausted with a known reset time. At reset time Cockpit re-reads official quota and sends only if every applicable window has room; otherwise it retries with backoff up to 20 checks or 8 days. If someone resumes or changes the session meanwhile, nothing is sent. Active jobs are persisted on disk so they survive plugin reloads. A job marked as unconfirmed after an interrupted dispatch is never retried automatically.

## Setup

Cockpit requires Paseo `0.22.1` or later. Its client UI supports desktop, web, iOS, and Android; daemon features are tested on Linux and macOS. See `README.md` in the repository for installation instructions.

Configure behavior per daemon host under **Settings → Plugins → Cockpit**:

- **Language:** `Auto` follows Paseo's locale and falls back to English; `English` and `Español` can be selected explicitly.
- **Continue prompt:** optional text used by Continue and quota-recovery resumes (defaults to `Continue` in English or `Continúa` in Spanish, max 200 characters).
- **Custom shortcuts:** up to 10 host-scoped prompt shortcuts (ID, label, and prompt up to 1,000 characters), resolved strictly on the daemon when executed.
- **AI session briefs:** off by default. When enabled, up to 8,000 characters of each settled session's last assistant message are sent to `opencode` or `claude` (fallback) to generate a short summary.
- **Read Claude Code transcripts:** off by default. When enabled, reads up to 512 KiB from the tail of matching files under `~/.claude/projects` to detect worktree working directories.
- **Query GitHub pull requests:** on by default. Runs `gh pr list` on non-default branches to show PR badges.
- **Enable local token usage snapshot:** off by default and disabled unless `COCKPIT_USAGE_SCRIPT` is set in the daemon environment. Executable paths cannot be configured from client Settings.
- **abliteration.ai credit balance:** on by default. Registers an `abliteration-ai` usage source in Paseo and renders its USD credit balance under the `opencode` card. If an API key is absent, discovery returns no accounts and sends no network requests.

Optional daemon environment variables: `COCKPIT_USAGE_SCRIPT` (path to an optional token-usage snapshot script), `COCKPIT_PYTHON` (Python interpreter override, defaults to `python3`), `COCKPIT_HARNESS_ROOT` (unified directory override for harness configs), `ABLIT_KEY` (optional API key for `abliteration.ai` credit balance, added as an account when it differs from OpenCode's `auth.json`), `PASEO_HOME` (Paseo daemon home override), `PASEO_CLI` (Paseo CLI path override), `XDG_STATE_HOME`, and `XDG_CONFIG_HOME`.

## Data access, storage, and limits

Cockpit runs these daemon subprocesses using `execFile` without a shell:

- `paseo usage` (with `--home` when configured) to read official account quotas and check quota recovery.
- `git` to inspect repository branches and worktrees.
- `gh` (`gh pr list`) only when **Query GitHub pull requests** is enabled.
- `opencode` or `claude` CLI only when **AI session briefs** is explicitly enabled; this transmits up to 8,000 characters of assistant text to the configured model provider.
- The script specified in `COCKPIT_USAGE_SCRIPT` only when both the environment variable and the **Enable local token usage snapshot** setting are enabled.

Local file reads on the daemon host:

- CLI login metadata (`~/.claude/.credentials.json`, `~/.codex/auth.json`, `~/.local/share/opencode/auth.json`, `~/.gemini/antigravity-cli/antigravity-oauth-token`): checks existence, file size, modification time, and read-permission mode bits only. Login OK means the file exists and is recent, not that the provider still accepts it.
- abliteration.ai usage source (when enabled): reads only the `abliteration-ai` key from `${XDG_DATA_HOME:-~/.local/share}/opencode/auth.json` (or `ABLIT_KEY` from the daemon environment) strictly to send a bearer-authenticated `GET https://api.abliteration.ai/v1/credits` request. The key is never returned in inputs, reports, logs, or UI.
- Harness size and config: counts instruction files, skill entries, and hook keys in JSON configuration files under standard user directories (or `COCKPIT_HARNESS_ROOT`).
- Claude Code transcripts: reads up to 512 KiB from the tail of matching `.jsonl` files under `~/.claude/projects` only when **Read Claude Code transcripts** is enabled.

Local state written under `${XDG_STATE_HOME:-~/.local/state}/paseo-cockpit/`: `prefs.json` (collapsed section state), `resume-jobs.json` (quota recovery queue), `usage.lock` (temporary refresh lock; `usage.json` is written by the external script and read by Cockpit only when enabled), and `briefs.json` plus temporary `brief-cwd/` and `brief-opencode-*/` directories (only if AI session briefs are enabled). Action reviews stay in memory. Cockpit keeps no telemetry and no screen-opening counter.

Known limits:

- Loads up to 200 non-archived Paseo sessions per refresh (`PAGE_LIMIT = 200`).
- Displays Paseo-managed subagents only; external provider-internal subagents are not probed.
- Allows selecting up to 30 sessions per batch action and up to 30 active quota-recovery jobs (20 checks or 8 days maximum).
- Windows `.cmd` CLI shims are not officially tested.
- Conversation navigation depends on the Paseo client exposing navigation callbacks.
