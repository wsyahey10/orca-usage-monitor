# Changelog

All notable changes are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/).

## [Unreleased]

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
