# Changelog

## 1.2.2 — 2026-12-30

### Bug Fixes

- Terminal title sync no longer renames other Trae CLI tabs when a new terminal creates a session title; each tab follows only its own session.

## 1.2.1 — 2026-12-29

### Improvements

- Updated the plugin description to mention Trae CLI terminal title sync.

## 1.2.0 — 2026-12-29

### Features

- Orca terminal tabs and split panes now sync their titles to the active Trae CLI session title, including `/rename` updates and `/resume` switches on macOS and Linux.
- Split pane title behavior can update only the pane title or both the pane and tab titles.
- Clicking the usage status bar item now refreshes usage and syncs terminal titles together.

### Improvements

- Added settings to turn terminal title sync on or off, set the maximum title length, and preserve manually renamed tabs.

## 1.1.4 — 2026-12-29

### Bug Fixes

- After the network comes back following a long outage, the status bar now refreshes automatically within about a minute instead of staying on the stale warning until clicked.

### Improvements

- The status bar uses Orca's built-in lightning icon, and the panel tab uses a matching line-style lightning bolt.
- The usage-by-model table in the panel expands to show every model instead of limiting its height.

## 1.1.3 — 2026-12-28

### Improvements

- Clarified in the manifest and README that this is an unofficial community plugin, and replaced the Trae brand mark in the icon, cover and panel tab icon with original artwork.
- Documented the read-only Orca `profile-state.db` access used for locale detection.

### Bug Fixes

- Windows: the browser sign-in fallback now validates the login URL and opens it with `rundll32` instead of `cmd /c start`.

## 1.1.2 — 2026-12-25

### Improvements

- Keeps the plugin folder free of development-only symlinks so Orca's plugin inspector and community directory checks accept it.

## 1.1.1 — 2026-12-24

### Bug Fixes

- Background refreshes no longer dismiss the waiting state or code input during enterprise browser login.
- Re-authorizing waits for a fresh CLI login instead of accepting the existing `auth.json` token.
- On Windows, stopping enterprise login now ends the CLI process tree so it no longer holds the callback port.
- When Trae CLI is missing, the plugin no longer sends an enterprise login notification.
- The panel shows the loading placeholder only while usage is loading, not when data is unavailable.
- Refresh and authorize keep working when the status bar cannot be updated.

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
