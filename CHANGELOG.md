# Changelog

All notable changes are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.2.0] - Phase 3

### Added

- Quota panel: one "% left" headline per provider (its most limiting window), tone-aware bars,
  reset countdowns, per-provider details with Antigravity model groups, and explicit loading,
  cached, stale, last-known, unavailable and error states. Refresh has a 30 s cooldown.
- Status-bar item with compact remaining quota per provider, `~` for stale values, unavailable
  providers in the tooltip, warning/danger tones at 20% / 5% left. Pressing it toggles the
  right sidebar (Orca's built-in action).
- Refresh when an agent finishes a turn (`agent.status.changed`, `agent:read`), debounced and
  storing nothing from the event.
- `npm run typecheck` with pinned TypeScript 7 and Node 24 typings (dev-only).
- `scripts/capture-screenshots.ps1` captures every panel state, theme and width plus the status
  bar into a folder outside the plugin; `-Only` retries named shots.

### Fixed

- A never-used quota bucket can no longer be a provider's headline or status-bar value while
  another window is in use.
- Quota bars are solid in the light theme (they rendered as hollow outlines).

### Changed

- Background refresh every 5 minutes instead of 60 s; an open panel refreshes each provider at
  most once per minute.
- Plugin requires Orca ≥ 1.4.248 (status-bar items).

## [0.1.0] - Phase 2

### Added

- Normalized data model that keeps subscription quota separate from session token analytics.
- Antigravity adapter (`agy usage --json`).
- Codex adapter (`codex app-server` `account/rateLimits/read`) with a CLI version gate and a
  fallback to the timestamped `rate_limits` snapshot in Codex session files.
- Claude adapter for the official status-line `rate_limits` shape; reports unavailable until a
  non-conflicting relay exists.
- Usage engine: per-provider scheduling, single-flight refreshes, a 30 s limit on manual
  refreshes, exponential failure backoff (5 to 30 min), persisted cache, freshness and expiry
  rules.
- Shell-free process and JSON-RPC runner with timeouts and output caps.
- Diagnostic sidebar panel and `diag.probe` worker request.
- Unit tests with synthetic fixtures; architecture docs and agent rules.
