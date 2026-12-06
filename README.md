# Orca Usage Monitor

A native [Orca](https://github.com/stablyai/orca) plugin that shows how much of your Claude Code,
Codex and Antigravity **subscription quota** is left, using each provider's own official sources.
It is the data layer for quota-aware agent routing in Orca.

> **Status: 0.2.0.** Quota collection, a sidebar panel and a status-bar item work against live
> data and are tested. Quota-aware agent routing comes later.

<p>
  <img src="docs/screenshots/details-dark.png" alt="Usage panel in Orca's dark theme with live Codex and Antigravity quota, both providers' details expanded, and Claude Code marked unavailable" width="300">
  <img src="docs/screenshots/details-light.png" alt="The panel in Orca's light theme with Antigravity details expanded, showing the Gemini and Claude/GPT model groups" width="300">
</p>

![Orca status bar with the item "Codex 83% · Antigravity 100%"](docs/screenshots/live-status-bar.png)

*Live data with details expanded, dark and light themes.*

<details>
<summary>Other states (synthetic data)</summary>

| Low quota, fallback and error | Worker unreachable | Loading |
|---|---|---|
| <img src="docs/screenshots/warning-dark.png" alt="Codex at 3% left in red with a Last known badge, Antigravity with an Error badge" width="240"> | <img src="docs/screenshots/offline-dark.png" alt="Callout: Couldn't reach the usage worker, with a Try again button" width="240"> | <img src="docs/screenshots/loading-dark.png" alt="Placeholders and spinners while the first checks run" width="240"> |

Captured with `scripts/capture-screenshots.ps1` (Orca minimized; synthetic fixtures from
`src/fixtures.ts` except the live panel and status bar). The low-quota shot is 260 px wide and
predates the bar being thinned from 4 px to 2 px.
</details>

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

## In Orca

- **Panel** (right sidebar, "Usage"): remaining quota per provider, led by the window that
  limits you first, with its reset countdown. Each provider expands into every window
  (Antigravity per model group), the source, confidence, plan and CLI version. Loading, cached,
  stale, last-known, unavailable and error states are labelled, never hidden. Refresh has a
  30 s cooldown.
- **Status bar:** one compact item, e.g. `Codex 82% · Antigravity 83%`. `~` marks a stale value,
  providers without data are listed in the tooltip, and the item turns amber at 20% left and red
  at 5%. Pressing it toggles the right sidebar (Orca has no API to open a specific panel).
- **Refresh policy:** every 5 minutes in the background, within a minute of an agent finishing a
  turn, and at most once a minute per provider while the panel is open. Checks never run a
  model.

## Security

- No credentials are read, copied, stored or logged. Quota comes from each provider's own CLI,
  which uses its own sign-in.
- No private endpoints (for example Anthropic's OAuth usage endpoint) and no model inference.
- Child processes run with `shell: false`, a fixed argument list, a timeout and an output cap.
  Their output is parsed in memory and dropped. Account ids, emails and credit balances are
  never kept.
- The plugin asks Orca for `trusted-worker` execution, its own storage (`storage:own`) and agent
  status (`agent:read`, used only as a refresh trigger; nothing from those events is stored).

## Install (development)

Requires Orca ≥ 1.4.248 with plugins turned on, plus whichever of `agy` and `codex` you use.

```sh
git clone https://github.com/wsyahey10/orca-usage-monitor
cd orca-usage-monitor
orca plugin dev load .     # Orca shows what the plugin may do and asks you to approve it
orca plugin open wsyahey10.usage-monitor --panel usage-monitor
```

## Develop

There is no build step and there are no runtime dependencies: Orca transpiles the TypeScript when
it loads. TypeScript and the Node typings are pinned dev dependencies for type-checking only.

```sh
npm ci                         # dev-only: typescript, @types/node
orca plugin types .            # version-matched typings into .orca/types (gitignored)
npm run typecheck
orca plugin validate . --json
orca plugin test . --json      # unit tests with synthetic fixtures
orca plugin check . --json     # renders the panel in each src/panel.check.ts scenario
orca plugin dev request . usage.refresh --json   # live refresh through the real worker
orca plugin dev request . diag.probe --json      # can the worker launch agy and codex?
```

## Layout

```
src/core/model.ts          normalized quota and analytics types
src/core/summary.ts        remaining %, headline window, tones, status-bar text (pure)
src/core/engine.ts         scheduling, single-flight, backoff, cache, freshness
src/core/adapters/         antigravity · codex (+ session fallback) · claude
src/core/exec.ts           shell-free process and JSON-RPC runner
src/worker.ts              plugin worker: usage.state, usage.refresh, diag.probe
src/panel.tsx              quota panel
src/fixtures.ts            synthetic states for tests and check scenarios
```

Design and decisions: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). Changes:
[CHANGELOG.md](CHANGELOG.md).

## Limitations

- Claude Code quota is unavailable (see above).
- The Codex app-server API is experimental, and its format may change between CLI versions.
  The adapter is tested against `codex-cli` 0.174.0 and degrades to the session snapshot,
  never to invented values.
- The status-bar item keeps the plugin worker running while the plugin is enabled. Measured cost
  is listed in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#verification).
- In a development checkout, `node_modules/` counts toward Orca's 50 MiB plugin limit (about
  34 MB today); installs from Git do not include it.
- Windows is the tested platform.

## License

[MIT](LICENSE). No code is taken from GPL-licensed projects.
