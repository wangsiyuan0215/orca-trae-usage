# Trae Usage

![Trae Usage for Orca](docs/images/hero.png)

**Trae CN enterprise seat quota and billing-cycle model spend, plus Trae CLI terminal title sync, in Orca.**

> **Unofficial community plugin.** Trae Usage is an independent community plugin for Orca. It is not made, endorsed, or supported by Trae or ByteDance. Trae and Trae CN are trademarks of their respective owners.

Enterprise users often work in Orca and quit Trae CN. The Trae CN extension can only refresh while that IDE stays open. Trae Usage reads the local Trae CLI enterprise login and shows the current cycle without Trae CN running.

![Trae Usage panel in Orca's right sidebar](docs/images/overview-dark.png)

## Install

```sh
orca plugin install wangsiyuan0215/orca-trae-usage
```

Approve the plugin's trusted-worker access, then open **Trae Usage** from the right sidebar.

## Features

- **Status bar overview.** `Trae Usage:` plus used and remaining seat-quota percent. Hover shows the enterprise name and spend.
- **Billing-cycle panel.** Enterprise name, cycle dates, reset day, seat quota, remaining amount and per-model spend.
- **Refresh.** About every 3 minutes, and on demand from the panel or status bar.
- **Enterprise login.** If Trae CLI is missing, on PAT login, or the token cannot query usage, click **Authorize enterprise login**. The plugin starts `traecli login --enterprise`. This replaces the default Trae CLI login on this machine. If the browser shows a code instead of returning to the plugin, open the Trae Usage panel and paste the code.
- **Terminal title sync.** Automatically renames Orca terminal tabs (and split panes) to the active Trae CLI session title. Updates on `/rename`, and on macOS and Linux tracks `/resume` switches through the local Trae CLI process; Windows falls back to Orca agent events and the local Trae title files. Manually renamed tabs are left alone by default. Click the usage status bar item to refresh usage and sync terminal titles together.
- **Follows Orca.** English and Simplified Chinese; light and dark theme.

![Status bar](docs/images/status-bar.png)

## Requirements

- Orca 1.4.274 or later
- Trae CLI
- A Trae CN enterprise account that can view personal usage
- Trae CLI signed in with enterprise browser login (`traecli login --enterprise`)

A personal access token login cannot query usage. The plugin will ask you to authorize.

Usage data may be delayed. The TRAE enterprise console remains the source of truth.

## 中文

> **非官方社区插件。** Trae Usage 是独立的 Orca 社区插件，与 Trae 或字节跳动无关，未获其认可或支持。

面向 **Trae CN 企业账号** 的 Orca 插件。在状态栏和右侧面板查看当前账期的席位额度和按模型花费，不需要一直开着 Trae CN。

安装后从右侧栏打开 **Trae Usage**。状态栏显示已用和剩余比例。PAT 登录无法查询用量，插件会提示授权。授权会替换本机默认的 Trae CLI 登录。如果浏览器没有自动回到插件、而是显示一串验证码，打开 Trae Usage 面板，把验证码贴进去并提交。

插件还会把 Orca 终端标签（和分屏面板）标题同步为当前 Trae CLI 会话标题；支持 `/rename`，macOS/Linux 通过本地 Trae CLI 进程跟踪 `/resume` 切换，Windows 使用 Orca 事件和本地标题文件。默认保护手动改名的标签。

## Permissions

| Capability | Why |
| --- | --- |
| `agent:read` | Read Orca's terminal agent list to match a terminal to its Trae CLI session. |
| `workspace:read` | List Orca workspaces when syncing terminal titles. |
| `storage:own` | Keep the last successful usage snapshot, the panel locale, and the titles the plugin applied (to preserve manual renames). The snapshot never contains the CLI token. |
| `settings:own` | Read the billing reset day and terminal title sync settings. |
| `notifications:show` | Tell you when enterprise login is required. The notification cannot start login by itself. |

The trusted worker reads the local Trae CLI login and calls the TRAE enterprise console. It does not send usage data anywhere else. For terminal titles it reads Trae CLI's local session index/state database and runs the local `orca` CLI to list and rename terminals.

Locale detection also reads Orca's local `profile-state.db` read-only (`src/locale.ts`) to pick up the `uiLanguage` setting. Nothing from that file is stored or sent; this will move to a Host API once one is available.

## Limits

- Needs Trae CLI enterprise browser login. PAT, personal tokens and encrypted CLI stores cannot query usage.
- Authorizing replaces the default Trae CLI login on this machine.
- Clicking the status bar refreshes or starts authorize; it cannot open the sidebar panel.
- Terminal title sync depends on Trae CLI's local session files and Orca's local CLI. On Windows live `/resume` detection falls back to Orca events and the local title files.
- Amounts are console billing figures and may be delayed.

## Develop

```sh
orca plugin validate .
orca plugin test .
orca plugin check .
orca plugin types .
node scripts/typecheck.mjs
rm -rf /tmp/trae-cov && NODE_V8_COVERAGE=/tmp/trae-cov orca plugin test . &&
  node .github/scripts/coverage.mjs /tmp/trae-cov
orca plugin dev watch .
```

The worker is `src/worker.ts`. The panel is components TSX in `src/panel.tsx`. `src/protocol.ts` types both sides. Terminal title sync lives in `src/trae-titles.ts`, `src/orca-terminal.ts` and `src/live-sessions.ts`. There is no build step. `node scripts/typecheck.mjs` runs strict TypeScript checking with `@types/node` inside git-ignored `.orca/typecheck`. `.github/scripts/coverage.mjs` enforces 100% coverage on `api.ts`, `auth.ts`, `usage.ts`, `i18n.ts`, `locale.ts`, `trae-titles.ts`, `orca-terminal.ts`, `live-sessions.ts`, `worker.ts` and `panel.tsx`.

GitHub Actions (`test.yml`) runs `validate`, `check`, `test` and typecheck on Ubuntu and Windows on every push, then enforces the merged 100% coverage gate across both. Every release is tagged only after that CI passes for the release commit and `validate`, `check`, `test`, typecheck and the merged coverage gate also pass locally on macOS.

## License

[MIT](LICENSE)

Terminal title sync is adapted from [ZL-Liu713/orca-terminal-session-title](https://github.com/ZL-Liu713/orca-terminal-session-title) (MIT, Copyright (c) 2026 ZL-Liu713).
