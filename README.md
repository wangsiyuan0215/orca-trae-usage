# Trae Usage

Orca plugin for **Trae CN enterprise accounts**. It shows current billing-cycle AI usage and seat quota in the Orca status bar and a right-sidebar panel. Trae CN does not need to stay open.

This repository is the Orca port of the Trae CN extension [trae-usage](https://github.com/wangsiyuan0215/trae-usage). The tree is still the Orca plugin scaffold; usage fetching and the authorize flow are not implemented yet.

## English

### Planned features

- **Status bar overview:** used and remaining seat-quota percent.
- **Billing-cycle panel:** enterprise name, cycle dates, quota progress, per-model spend, last update time.
- **Refresh:** periodic and manual, without Trae CN running.
- **Enterprise login:** if Trae CLI is missing, on PAT login, or the token cannot query usage, the plugin asks you to authorize. Clicking starts `traecli login --enterprise` in the system browser.

### Planned setup

1. Install Trae CLI.
2. Install this plugin in Orca and approve its trusted-worker access.
3. If asked, click **Authorize** and finish enterprise SSO in the browser. This replaces the default Trae CLI login on this machine.

Usage data may be delayed. The TRAE enterprise console remains the source of truth.

## 中文

面向 **Trae CN 企业账号** 的 Orca 插件。在状态栏和右侧面板查看当前账期的 AI 用量和席位额度，不需要一直开着 Trae CN。

当前仓库仍是 Orca 插件脚手架，用量拉取和授权流程尚未实现。

### 计划功能

- **状态栏额度概览**：已用和剩余席位额度比例。
- **账期面板**：企业名、账期、额度进度、按模型花费、上次更新时间。
- **刷新**：定时和手动刷新，不依赖 Trae CN 是否打开。
- **企业登录**：CLI 未安装、当前是 PAT 登录、或 token 无法查询用量时，提示授权。点击后在系统浏览器中执行 `traecli login --enterprise`。

### 计划使用方式

1. 安装 Trae CLI。
2. 在 Orca 中安装本插件，并批准 trusted-worker 权限。
3. 如被提示，点击 **授权登录**，在浏览器完成企业 SSO。这一步会替换本机默认的 Trae CLI 登录。

用量数据可能有延迟，请以 TRAE 企业控制台为准。

## Develop

```sh
orca plugin validate .
orca plugin test .
orca plugin check .
orca plugin dev watch .
```

The worker is `src/worker.ts`. The panel is components TSX in `src/panel.tsx`. `src/protocol.ts` types both sides. There is no build step.

Orca names the publisher after the install source: the GitHub owner, or `local` for a folder.

## License

[MIT](LICENSE)
