# Changelog

## 1.1.0 — 2026-12-24

### Features

- The status bar shows `Refreshing…` with a refresh icon while usage is loading, then returns to the quota percent.

## 1.0.0 — 2026-12-23

### Features

- Status bar shows `Trae Usage:` with used and remaining seat-quota percent. Hover shows the enterprise name and spend.
- The sidebar panel shows the enterprise, billing cycle, reset day, seat quota, remaining amount, and per-model spend for the current cycle.
- Usage refreshes about every 3 minutes, and on demand from the panel or status bar. Trae CN does not need to stay open.
- If Trae CLI is missing, signed in with a PAT, or cannot query usage, Authorize starts enterprise browser login. If the browser shows a code, paste it in the Trae Usage panel.
- The panel follows Orca's light and dark theme, and English or Simplified Chinese.
