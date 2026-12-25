# AGENTS.md

Paseo plugin `cockpit`: multi-harness session overview (`claude`, `codex`, `opencode`, `antigravity`), official account quotas, login file metadata, harness sizes, batch actions, quota recovery scheduler, English/Spanish localization, host-scoped Settings, and optional full-height sidebar view.

Repository: `sixsevenappslab/paseo-cockpit`.

## Runtime boundaries

Paseo compiles client and server entries separately and rejects cross-boundary imports (including type-only and transitive imports):

- `index.client.tsx` and `client/` — Paseo app UI (desktop, web, iOS, Android). React Native primitives only (`View`, `Text`, `Pressable`, `ScrollView`, `TextInput`). Never use HTML elements, `className`, `onClick`, or DOM globals outside `client/web.ts` (gated on `Platform.OS === "web"`). Take all colors from `theme.colors`.
- `index.server.ts` and `server/` — Node daemon subprocess. Never import `client/`, React, or React Native.
- `shared/` — Zod contracts and plain values only.
- Never place code modules at the plugin root outside `index.client.tsx` and `index.server.ts`.

## Verification

```bash
npm ci --ignore-scripts --no-audit --no-fund
npm run typecheck
npm test
npm pack --dry-run --ignore-scripts
! grep -rnE 'document\.|window\.(location|document|history|navigator|localStorage|sessionStorage|open|innerWidth|innerHeight|addEventListener|removeEventListener|matchMedia|requestAnimationFrame|screen|devicePixelRatio)|localStorage|navigator\.|className=|onClick=' client/ --exclude=web.ts
```

## Local install and reload

```bash
paseo plugin install /absolute/path/to/paseo-cockpit
paseo plugin reload cockpit
```

Never restart the Paseo daemon to load plugin changes; use `paseo plugin reload cockpit`. Always install local development checkouts from a persistent directory rather than a temporary worktree.

## Publishing and git workflow

- Open a pull request to `main` and wait for CI (`validate`) to pass before merging.
- Keep `OVERVIEW.md` and `OVERVIEW.es.md` factual and free of install commands (`paseo plugin add`, `npm install`, `npm i`) and em dashes (`—`).
- Keep commits and code comments in English. Never commit `.env`, credentials, tokens, or personal paths.
