# AGENTS.md — Trae Usage (Orca plugin)

Agent-facing context for this repo. Conventions follow `orca-multi-repo-git`; the product facts come from the Trae CN extension `trae-usage` 1.2.0 and the 2026-12-23 auth research.

## What this is

Orca plugin that shows the **current Trae CN enterprise account's billing-cycle AI usage and seat quota** in the status bar and a right-sidebar panel. Trae CN does not need to stay open.

- **Plugin name:** Trae Usage (Unofficial) (`orca-plugin.json` `name`)
- **Plugin id:** `trae-usage` (panel id `trae-usage`). The folder is `orca-trae-usage` because plugin ids cannot start with `orca-`. Loaded locally as `local.trae-usage`.
- **Current version:** see `orca-plugin.json` (do not hardcode here)
- **Runtime:** Orca plugin manifest v2, `pluginApi: 1`, `execution: "trusted-worker"`. Worker is TypeScript (`src/worker.ts`, Orca transpiles, no build step). Panel is components TSX (`src/panel.tsx`, `ui: "components"`). Do not switch this repo to an HTML panel. Match the Trae Usage 1.2.0 webview layout with catalog components.
- **Current tree:** usage worker, authorize flow, status bar, and components panel are implemented. Listing cover and screenshots live in `media/`; README images live in `docs/images/`.
- **Sibling products:** VS Code/Trae CN extension lives in `/Users/siyuan.wang/Works/trae-usage`. This plugin reuses its usage math and console APIs, not `icube.common.getToken`.

## Business problem

Enterprise users work in Orca and often quit Trae CN. The Trae CN extension can only refresh while that IDE is running, because it reads the IDE token. This plugin should:

1. Show used / remaining seat-quota percent in the Orca status bar
2. Show enterprise name, billing cycle, quota progress, and per-model spend in the sidebar
3. Refresh on a timer and on demand, without Trae CN running
4. When CLI login cannot query usage, prompt the user and start enterprise browser login on click

Match Trae Usage 1.2.0, not the earlier survey copy about today's spend and session rows.

## Architecture (one sentence)

`worker.ts` reads the local Trae CLI enterprise browser login, POSTs to the enterprise console usage APIs, then updates the status bar and answers the panel.

```text
┌─────────────────────────────┐  plugin.request('usage.*')  ┌──────────────────────────────┐
│ src/panel.tsx (components)  │ ──────────────────────────► │ src/worker.ts (trusted)      │
│  status / quota / models    │ ◄────────────────────────── │  auth → api → usage          │
│  authorize / refresh        │  'usage.changed'            │  statusBar.update, poll      │
└─────────────────────────────┘                             └──────────────┬───────────────┘
                                                                           │
                                                    ~/.trae/cli/auth.json  │  fetch
                                                    traecli login --enterprise
                                                                           ▼
                                                         console.enterprise.trae.cn
```

### Source map

| File | Responsibility |
| --- | --- |
| `orca-plugin.json` | Manifest: panel, later commands / status bar / settings / capabilities |
| `src/protocol.ts` | Panel ↔ worker contract (`PluginRequests` / `PluginPanelEvents`) |
| `src/worker.ts` | Activate: handlers, refresh loop, status bar, authorize |
| `src/auth.ts` | Find `traecli`, read `auth.json`, start `traecli login --enterprise` |
| `src/api.ts` | Console usage HTTP: quota, model usage, user info |
| `src/usage.ts` | Billing cycle, model-usage summarize, money formatting |
| `src/panel.tsx` | Components panel: authorize states, quota, model table |
| `src/trae-titles.ts` | Read Trae CLI session titles (`session_index.jsonl`, `state_5.sqlite`), sanitize/truncate, protect manual renames |
| `src/orca-terminal.ts` | Resolve local `orca` CLI, list terminals/layouts, rename tabs and panes |
| `src/live-sessions.ts` | Bind Orca terminals to Trae CLI session files via `ps`/`lsof` (Linux `/proc`); Windows returns none |
| `src/i18n.ts` | English source strings and Simplified Chinese for `zh*` |
| `src/locale.ts` | Worker locale: panel-stored Orca locale, else Orca `uiLanguage` / OS locale |
| `src/*.test.ts` / `src/panel.test.tsx` | `orca/testing` tests; mock auth files and `fetch` |
| `src/panel.check.ts` | `orca plugin check` scenarios |
| `scripts/typecheck.mjs` | Strict `tsc` check with `@types/node` inside git-ignored `.orca/typecheck` |
| `.github/scripts/coverage.mjs` | 100% coverage gate: merges `NODE_V8_COVERAGE` dirs and lists every unexecuted position |
| `.github/workflows/test.yml` | GitHub Actions: validate, types, check, test + typecheck, then the 100% coverage gate on Ubuntu and Windows; each OS job enforces the gate itself |
| `media/icon.png` | Plugin icon (original artwork) |
| `media/cover.png`, `media/screenshot-*.png` | Marketplace cover (original artwork, no brand marks) and screenshots |
| `docs/images/` | README hero, panel and status-bar images |
| `.orca/` | Generated typings, local screenshots — git-ignored |

Port billing-cycle and summarize logic from `trae-usage/src/usage.js`. Do not copy the VS Code UI files.

## Data source (remote, read-only)

Host default: `https://console.enterprise.trae.cn`. Header: `X-Cloudide-Token: <CLI access token>`. `code === 0` means success.

| Endpoint | Body | Used for |
| --- | --- | --- |
| `POST /trae/gtm/tob/api/v1/config/get_user_model_usage` | `{}` | Per-model spend for the current period |
| `POST /trae/gtm/tob/api/v1/config/get_personal_quota` | `{}` | `user_model_quota.seat_pool_currency_quota` |
| `POST /cloudide/api/v3/trae/GetUserInfo` | `{}` | Enterprise name, once per login |

Today's detail rows (`get_user_token_usage_detail`) are out of scope for the first version. Model usage is the current billing period, not "today".

`get_user_model_usage` `user_usage_list[].in_seat_detail.chat_usage_details[]` fields used: `config_name`, `display_name`, `total_token_usage`, `total_cost_currency`, `model_call_count`. Do not rely on `input_token_usage` / `output_token_usage` (observed always 0).

## Auth contract

Trae CN is not required. The only login that queried usage in research is Trae CLI **enterprise browser SSO**:

- Command: `traecli login --enterprise`
- Stored at `~/.trae/cli/auth.json` (`0600`) on this machine
- Need: `trae.login_method === "trae_tob_browser"` and `trae.credential_kind === "cloud_ide_jwt"`
- Token field: `trae.access_token`. Expiry: `trae.expires_at`. User id: `trae.user_id`

These do **not** work for usage:

| Login | Usage APIs |
| --- | --- |
| CLI PAT (`trae_pat`) | HTTP 200, `code: 30017` 当前账号无权访问此功能 |
| `trae-lt-...` personal token | 30017 with `X-Cloudide-Token`, 30011 with Bearer |
| `traecli login --from-app` | Credential in encrypted `traecli_auth.age`; do not decrypt |
| `traecli app-server` `account/rateLimits/read` | `browser account authentication required` |
| Enterprise OpenAPI + `app_id` / `app_secret` | Admin path; out of scope |

A no-TTY probe of `traecli login --enterprise` completed through the localhost callback when the browser already had an enterprise session. The CLI still prints a paste-the-code fallback.

Rules:

- Read **access token only**. Never read, log, or store the refresh token.
- Never write the token into Orca storage, settings, secrets, cache files, panel payloads, or logs. Log `userId` and login method only.
- Do not refresh the token. On expiry, ask the user to authorize again (CLI writes a new login).
- Do not decrypt `traecli_auth.age`, Keychain, Trae CN cookies, or Trae app storage.
- Do not start login until the user clicks the status bar or the panel button. A desktop notification cannot run a command.
- `traecli login --enterprise` already opens the browser. The plugin opens the printed URL only if the CLI reports it could not open a browser. A second window cannot reach the first login's localhost callback, so that page shows a paste code.
- Authorizing replaces the machine's default Trae CLI login. Say that in the panel.
- Resolve `traecli` from `TRAECLI_PATH` (override, also used by tests), then `PATH`, `~/.local/bin`, `/usr/local/bin`, `/opt/homebrew/bin` (plus `%APPDATA%\npm` on Windows). GUI Orca often has a short `PATH`.
- If `auth.json` is missing and only an encrypted store exists, show that this CLI login cannot be read yet.

## Commands / UX surface (planned)

- Status bar item `usage`: text like `Trae Usage: 12.34% (87.66% Left)` / `Trae 用量：12.34%（剩余 87.66%）` (≤ 64 chars). Tooltip is plain text (≤ 256): enterprise name and spend / quota. Tones: `neutral` / `warning` / `danger`. Worker locale follows the panel-stored Orca locale, then Orca `uiLanguage`, then the OS locale. Panel strings follow `env.locale`; catalog controls follow `env.theme`.
- Clicking the status bar runs a command only. Orca has no API to open this panel. Needs-auth click starts authorize; otherwise refresh.
- Commands: `traeUsage.refresh`, `traeUsage.authorize`
- Setting: `billingResetDay` (integer, default 25), same fallback as the Trae CN extension
- Panel: quota, cycle, models table, refresh, authorize / waiting / error states. English source strings; `zh*` locales use Simplified Chinese. Follow `env.locale` and `env.theme`. Right-sidebar icon is a line-style lightning bolt as an inline stroke path icon, scaled to a 24-unit viewBox so it matches neighboring tab icons; Orca draws it in the theme color. Status bar icons stay built-in names.
- Refresh about every 3 minutes with jitter and backoff, matching 1.2.0. No window-focus event; the worker stays up because status bar items are contributed.
- Notification (`notifications:show`) only reminds: click the status bar or open the Trae Usage panel.

## Develop & verify

```bash
O=/Applications/Orca.app/Contents/Resources/bin/orca   # `orca` is not on PATH on this machine
$O plugin validate .
$O plugin test .
$O plugin check .
$O plugin types .          # refreshes .orca/types for this Orca
node scripts/typecheck.mjs # strict tsc with @types/node
rm -rf /tmp/trae-cov && NODE_V8_COVERAGE=/tmp/trae-cov $O plugin test . &&
  node .github/scripts/coverage.mjs /tmp/trae-cov   # 100% coverage gate
$O plugin dev watch .   # load + stream logs/reloads
```

Plain `npx tsc -p .` is wrong here: there is no local `typescript` (npx fetches the placeholder `tsc` package) and `node` types are not in `.orca/types/tsconfig.json`. Use `node scripts/typecheck.mjs`. Tests inject a fake `traecli` through `TRAECLI_PATH` + `TRAECLI_HOME` and fake files/browsers where needed, so they pass on machines without Trae CLI. `plugin check` mounts the panel with the real worker: with an enterprise CLI login on the machine it renders live/cached usage, and without `traecli` it renders the CLI-missing state.

**Coverage (required):** `.github/scripts/coverage.mjs` gates `api.ts`, `auth.ts`, `usage.ts`, `i18n.ts`, `locale.ts`, `trae-titles.ts`, `orca-terminal.ts`, `live-sessions.ts`, `worker.ts` and `panel.tsx` at **100%** of mapped code positions. Tests must cover every branch with mocks/fakes (platform switches via `process.platform` descriptors, fake CLIs/tools, `Date.now` skew, fake `fetch`, `node:sqlite` profile DBs) rather than skipping OS paths; each CI matrix job (Ubuntu and Windows) runs the same gate on its own coverage, and the local macOS pre-push hook runs it locally. Add a test for each new branch; never lower the gate.

## Pre-push gate (local macOS)

`.githooks/pre-push` is installed on this machine (`git config core.hooksPath .githooks` plus a `.git/hooks/pre-push` symlink so TRAE sessions chain it). Every `git push` runs `orca plugin validate .`, `orca plugin test .` and `.github/scripts/coverage.mjs` (100% coverage); a failure blocks the push. The working tree must be clean. Never use `git push --no-verify`. Fresh clone: `git config core.hooksPath .githooks`. Override the Orca binary with `ORCA_BIN` if it is not at `/Applications/Orca.app`.

## Local sync (Orca dev plugin)

After any change that affects the running plugin (panel, worker, manifest), reload end-to-end. Do not wait for the user to say 同步:

1. `$O plugin validate .` and `$O plugin test .` pass.
2. `$O plugin dev reload .` — if capabilities changed, Orca asks for `--approve <fingerprint>`; show the fingerprint, do not approve silently.
3. Optionally `$O plugin shot . --panel trae-usage --theme light|dark --out .orca/shots/<name>.png`.
4. If the panel still shows old UI, tell the user once to reopen the panel. Do not restart Orca.

Docs-only edits (`AGENTS.md`, comments) do not require a reload. Logs: `$O plugin logs local.trae-usage`.

## Publish

Public repo `wangsiyuan0215/orca-trae-usage`, branch `main`, topic `orca-plugin`. Releases are an annotated tag `vX.Y.Z` plus a GitHub Release whose notes are that version's CHANGELOG section (see `v1.0.0`). Listing description, cover and screenshots follow `orca-multi-repo-git`. Do not commit screenshots that show tokens or `auth.json`.

**Release flow (required before every publish — pushing to GitHub alone is not a release; when the user says 发版, run this flow end-to-end):**

1. **Release commit:** bump `orca-plugin.json` `version` and add the user-facing CHANGELOG section `## X.Y.Z — <date>` in the same commit on `main`, then push (`git push origin main`). The push triggers `.github/workflows/test.yml` on Ubuntu + Windows; wait for that exact commit's run to finish with `success`.
2. **Local macOS gate:** run the local tests + 100% coverage gate on the same commit and clean working tree (see the platform gates below). Do not tag or publish while any platform is pending or failed.
3. **Confirm with the user:** show the proposed CHANGELOG section and wait for explicit approval; local `dev reload` / `dev load` is not a publish.
4. **Automated publish:** after approval, run `.github/workflows/publish.yml` with `workflow_dispatch` and input `version=X.Y.Z` (e.g. `gh workflow run publish.yml -f version=X.Y.Z`). It verifies the run is from `main`, `orca-plugin.json` `version` = input = the `CHANGELOG.md` section `## X.Y.Z — <date>` (extracted as GitHub Release notes; missing section/user-facing groups fail), the `vX.Y.Z` tag does not exist, a successful `test.yml` run exists for the exact `HEAD` SHA, and the `orca-plugin` topic is set; then it creates and pushes the annotated tag `vX.Y.Z` and creates the GitHub Release.
5. **Orca publish:** the Orca community catalog (`stablyai/orca-community-plugins`) is generated from the `orca-plugin` topic + pushed tag and picks up the new tag by itself — never open a PR there. (`docs/reference/plugin-authoring.md#5-publish-to-a-catalog` with `orca plugin release-entry .` is only for pinned own/custom catalogs.)
6. **Done only when:** CI tests passed, `publish.yml` succeeded (tag + GitHub Release), and the community catalog lists the new tag. Do not stop at `git push origin main`.

**Release constraint (required before every publish):**

1. **CHANGELOG / GitHub Release notes = plugin user-facing only.** Newest first: `## <version> — <date>`, grouped `### Features` / `### Bug Fixes` / `### Improvements` (omit empty groups).
2. **Do not** put CI, AGENTS, publish plumbing, or internal refactors with no UX change in `CHANGELOG.md`.
3. **Tooling-only changes get no version bump and no release.**
4. If the pitch changes, update `orca-plugin.json` `description` and `README.md` together.
5. Bump `orca-plugin.json` `version` and write the CHANGELOG section in the same release commit.
6. **Tag only a tested commit — Windows and Linux via GitHub Actions, macOS locally.** Never create the tag or GitHub Release until **all three** pass on the exact release commit:
   1. Commit the version + CHANGELOG release commit on `main` (clean working tree) and push it: `git push origin main`.
   2. Windows + Linux CI: wait for the `test.yml` run of that exact commit and require `success` (if the run does not appear immediately after push, retry `gh run list` after a few seconds):

      ```bash
      SHA="$(git rev-parse HEAD)"
      RUN_ID=""
      for _ in $(seq 1 15); do
        RUN_ID="$(gh run list --workflow test.yml --event push --branch main --commit "$SHA" --limit 1 --json databaseId --jq '.[0].databaseId // empty')"
        test -n "$RUN_ID" && break
        sleep 2
      done
      test -n "$RUN_ID" && gh run watch "$RUN_ID" --exit-status &&
        SHA="$SHA" gh run view "$RUN_ID" --json headSha,conclusion,jobs --jq '
          (.headSha == env.SHA) and (.conclusion == "success") and
          ([.jobs[] | .name | select(startswith("Tests ("))] | sort == ["Tests (ubuntu-latest)", "Tests (windows-latest)"]) and
          ([.jobs[] | .conclusion] | all(. == "success"))' | grep -q true
      ```
   3. macOS locally on the same commit and clean working tree, with the 100% coverage gate:

      ```bash
      O=/Applications/Orca.app/Contents/Resources/bin/orca
      rm -rf /tmp/trae-release
      test -z "$(git status --porcelain)" && test "$(git rev-parse HEAD)" = "$SHA" &&
        "$O" plugin validate . && "$O" plugin check . &&
        "$O" plugin types . && node scripts/typecheck.mjs &&
        NODE_V8_COVERAGE=/tmp/trae-release/macos "$O" plugin test . &&
        node .github/scripts/coverage.mjs /tmp/trae-release/macos
      ```

   If any of the three fails or is still running, do not tag or create the GitHub Release.
7. **Before any real publish, the user must confirm the CHANGELOG content.** Show the proposed section and wait for explicit approval. Local `dev reload` is not a publish.
8. Only after 6 and 7 pass, run `.github/workflows/publish.yml` (`gh workflow run publish.yml -f version=X.Y.Z`) to create the tag and GitHub Release. If the workflow cannot run, the manual fallback is (replacing `X.Y.Z` with the new version):

   ```bash
   git tag -a vX.Y.Z -m vX.Y.Z && git push origin vX.Y.Z
   gh release create vX.Y.Z --title vX.Y.Z --notes "<the confirmed CHANGELOG section for X.Y.Z, starting at '## X.Y.Z — date'>"
   ```

## Pending decisions / open questions

- Current machine default CLI login is still PAT. Implementation must treat that as needs-auth.
- If a later Trae CLI stores only encrypted credentials, reading `auth.json` will stop working; do not decrypt as a workaround.
- Dedicated enterprise console host is unknown; keep a `baseUrl` setting only if a real dedicated host shows up.
- Session-level usage detail is not in 1.2.0 and stays out unless asked.

## Platform differences (required for every feature)

Every feature must account for platform differences at both the **host** level and the **OS** level. Do not assume "Orca on macOS" just because that is the local dev machine.

- **Host:** Orca versions differ in plugin API (`pluginApi`, `engines.orca`), capabilities, panel controls, and `env.locale` / `env.theme` fields. Use only APIs present in `.orca/types`; when a capability is missing, degrade rather than break the worker. GUI-launched Orca and terminal-launched Orca have different `PATH` / env.
- **OS:** macOS / Windows / Linux. Build paths with `os.homedir()` + `path.join` (`~/.trae/cli/auth.json` becomes `%USERPROFILE%\.trae\cli\auth.json` on Windows). `findTraecli()` covers `.exe` / `.cmd` and per-OS dirs (`%APPDATA%\npm` on Windows); `startEnterpriseLogin()` spawns `.cmd` / `.bat` via `shell: true` with quoted path and `windowsHide: true`. Keep that working — CI runs on Ubuntu and Windows, so OS-only code paths also need `process.platform` guards and cross-platform tests (fake executables via `TRAECLI_PATH`, never bare `#!/bin/sh` scripts in tests). The `0600` mode check is meaningless on Windows — do not fail on it. Opening the browser, line endings in CLI output (`\r\n` vs `\n`), and process termination (`SIGTERM` vs Windows) also differ. Live interactive `traecli login --enterprise` and real console usage have only been verified on macOS.
- Local debug commands (`/Applications/Orca.app/...`) are for this machine only; do not bake them into code.
- If a platform cannot be supported or verified, say so explicitly in the code (`shortcut:` comment) or under "Known ceilings" — never silently assume it works.

## Coding conventions for agents

- **Smallest correct diff.** No new runtime deps and no root `package.json` (`scripts/typecheck.mjs` installs pinned `typescript` + `@types/node` only inside git-ignored `.orca/typecheck`), no abstractions, no drive-by refactors.
- Worker: TypeScript, strict typings from `.orca/types`. Shared types live in `src/protocol.ts`.
- Panel: components TSX, Orca catalog controls. Layout follows the Trae Usage 1.2.0 webview: title and actions, cycle/reset, quota, model table, footer. Quota and model sections have no outer border or padding. No custom HTML panel.
- UI strings: English in code, Simplified Chinese for `zh*` via a small dictionary. No i18n framework.
- Leave one runnable check for non-trivial logic in the matching `*.test.ts`. Mock `auth.json` and `fetch`; never hit the live console from tests. Every key file (`api.ts`, `auth.ts`, `usage.ts`, `i18n.ts`, `locale.ts`, `worker.ts`, `panel.tsx`) must stay at 100% coverage under `.github/scripts/coverage.mjs`; use cross-platform mocks (fake CLI/tools, platform descriptors, temp homes) instead of OS-skipped code paths.
- Field names come from observed responses, not guessed.

## Boundaries — do not

- Do not log, persist, display, or send the access token or refresh token anywhere except the usage request header.
- Do not send usage data anywhere except the user's own TRAE enterprise console.
- Do not call OpenAPI, decrypt CLI stores, or scrape Trae CN.
- Do not start browser login without a click.
- Do not restart Orca or approve plugin capabilities on the user's behalf.
- Do not commit `.orca/`, secrets, tokens, `auth.json`, or raw usage dumps.
- Do not put CI / AGENTS / non-UX changes into `CHANGELOG.md`, and do not publish before the user confirms the CHANGELOG.
- Do not tag or create a GitHub Release until CI (Windows + Linux) and local macOS checks pass on that exact commit.

## Quick change recipes

| Goal | Touch |
| --- | --- |
| Status bar text / tooltip | `updateStatusBar()` in `src/worker.ts` |
| UI strings / locale | `src/i18n.ts`, `src/locale.ts` |
| Billing cycle / summarize | `src/usage.ts` (ported from `trae-usage/src/usage.js`) |
| Console HTTP | `src/api.ts` |
| Read CLI login / start SSO | `src/auth.ts` |
| Panel layout / authorize button | `src/panel.tsx` |
| Request names | `src/protocol.ts` |
| Manifest / commands / settings | `orca-plugin.json` |

## Known ceilings (intentional)

- Depends on Trae CLI's on-disk login format and on undocumented console APIs. Either can change.
- Amounts are console billing figures and may be delayed.
- Status bar click cannot open the sidebar panel.
- Desktop notifications cannot start authorize.
- Authorizing changes the default Trae CLI login for every `traecli` on this machine.
