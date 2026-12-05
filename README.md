# Orca Usage Monitor

A native [Orca](https://github.com/stablyai/orca) plugin that shows how much of your Claude Code,
Codex and Antigravity **subscription quota** is left, using each provider's own official sources.
It is the data layer for quota-aware agent routing in Orca.

> **Status: 0.1.0, core engine.** Quota collection, caching and staleness handling work and are
> tested. The panel is a plain diagnostic view; the polished dashboard and routing come later.

## What it reports

| Provider | Source | Status |
|---|---|---|
| Antigravity | `agy usage --json` | ✅ Official. Weekly and 5-hour buckets per model group. |
| Codex | `codex app-server` → `account/rateLimits/read` | ✅ Official, **experimental** API. Falls back to the last `rate_limits` snapshot Codex wrote to its session files, labelled with its age. |
| Claude Code | Status-line `rate_limits` | ⚠️ **Unavailable.** Orca already owns Claude Code's single status-line slot, and there is no non-conflicting way to relay it yet. Shown as unavailable rather than guessed. |

Every value carries its source, a confidence level and the time it was observed. Values go
**stale** after two refresh intervals, and a window whose reset time has passed shows no
percentage at all. Token counts are kept separately as analytics and are never turned into a
quota estimate.

## Security

- No credentials are read, copied, stored or logged. Quota comes from each provider's own CLI,
  which uses its own sign-in.
- No private endpoints (for example Anthropic's OAuth usage endpoint) and no model inference.
- Child processes run with `shell: false`, a fixed argument list, a timeout and an output cap.
  Their output is parsed in memory and dropped. Account ids, emails and credit balances are
  never kept.
- The plugin asks Orca only for `trusted-worker` execution and its own storage (`storage:own`).

## Install (development)

Requires Orca ≥ 1.4.246 with plugins turned on, plus whichever of `agy` and `codex` you use.

```sh
git clone https://github.com/wsyahey10/orca-usage-monitor
cd orca-usage-monitor
orca plugin dev load .     # Orca shows what the plugin may do and asks you to approve it
orca plugin open wsyahey10.usage-monitor --panel usage-monitor
```

## Develop

There is no build step and there are no npm dependencies: Orca transpiles the TypeScript when it
loads.

```sh
orca plugin types .            # version-matched typings into .orca/types (gitignored)
orca plugin validate . --json
orca plugin test . --json      # unit tests with synthetic fixtures
orca plugin check . --json     # renders the panel in each src/panel.check.ts scenario
orca plugin dev request . usage.refresh --json   # live refresh through the real worker
orca plugin dev request . diag.probe --json      # can the worker launch agy and codex?
```

## Layout

```
src/core/model.ts          normalized quota and analytics types
src/core/engine.ts         scheduling, single-flight, backoff, cache, freshness
src/core/adapters/         antigravity · codex (+ session fallback) · claude
src/core/exec.ts           shell-free process and JSON-RPC runner
src/worker.ts              plugin worker: usage.state, usage.refresh, diag.probe
src/panel.tsx              diagnostic panel
```

Design and decisions: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). Changes:
[CHANGELOG.md](CHANGELOG.md).

## Limitations

- Claude Code quota is unavailable (see above).
- The Codex app-server API is experimental, and its format may change between CLI versions.
  The adapter is tested against `codex-cli` 0.174.0 and degrades to the session snapshot,
  never to invented values.
- Refreshes run while Orca's plugin worker is running; refreshes driven by agent events need
  an extra Orca capability and come later.
- Windows is the tested platform.

## License

[MIT](LICENSE). No code is taken from GPL-licensed projects.
