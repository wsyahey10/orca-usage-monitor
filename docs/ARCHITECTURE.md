# Architecture

Usage Monitor is a native Orca plugin (`trusted-worker`). A background Node worker collects
subscription quota from each provider's **own official CLI**, normalizes it, caches it in the
plugin's storage, and answers the sidebar panel. Panels have no network or process access; only
the worker launches child processes.

```
Orca plugin host
 ├─ worker (src/worker.ts)                 Node process, starts on first panel request
 │   └─ UsageEngine (src/core/engine.ts)   scheduling · single-flight · backoff · cache
 │       ├─ antigravity adapter  ── agy.exe usage --json                 (official)
 │       ├─ codex adapter        ── codex.exe app-server                 (official, experimental API)
 │       │                          └─ fallback: ~/.codex/sessions rate_limits snapshot
 │       └─ claude adapter       ── status-line rate_limits relay file   (not available yet)
 └─ panel (src/panel.tsx)          diagnostic view; plugin.request / plugin.on only
```

## Data model (`src/core/model.ts`)

Two separate families, never mixed:

| Family | Type | Meaning |
|---|---|---|
| Subscription quota | `QuotaSnapshot` → `QuotaWindow[]` | What the provider reports as used of a real limit window: `usedPct`, `resetsAt`, `windowMinutes`. |
| Session analytics | `SessionAnalytics` | Token counts observed locally. Informational only. **Never** converted into a quota estimate. |

Every snapshot carries `source`, `confidence` (`official`, `official-experimental`,
`fallback-snapshot`), `observedAt` (when the data was true) and `fetchedAt` (when we read it).

## Child-process policy (`src/core/exec.ts`, `src/core/binaries.ts`)

- `execFile`/`spawn` with `shell: false` and a fixed argv only. No string commands, no
  `.cmd`/`.ps1` shims (Node refuses them without a shell on Windows anyway); `binaries.ts`
  resolves native executables (`agy.exe`, Codex's vendored `codex.exe`).
- Every launch has a timeout and an output cap. Output is parsed in memory and dropped;
  it is never logged, stored or posted. Errors are reduced to a `ReasonCode`.
- Verified in the real Orca worker (Node v24.22.3): `agy --version` 273 ms,
  `codex --version` 64 ms.

## Providers

### Antigravity: `agy usage --json` (official)

Free, local, no model inference. Parse `command.data.groups[].buckets[]`:

| Field | Mapping |
|---|---|
| `id` | `QuotaWindow.id` |
| group `name` + bucket `window` | `label` (e.g. `Gemini Models · 5-hour`) |
| `window` `'5h'` / `'weekly'` | `kind`, `windowMinutes` 300 / 10080 |
| `remaining_fraction` (0–1) | `usedPct = round1((1 − f) × 100)`, clamped |
| `reset_time` ISO | `resetsAt`; the Unix epoch (`1970-01-01T00:00:00Z`) means the bucket is unused → `resetsAt: null`, `idle: true` |

Requires top-level `status === 'SUCCESS'`; anything else is `parse_failed`. The token `usage`
block in the same output belongs to the CLI invocation itself, not to quota, and is ignored.

### Codex: app-server `account/rateLimits/read` (official, experimental)

`codex app-server` speaks newline-delimited JSON-RPC on stdio (no `jsonrpc` field):

1. `{"method":"initialize","id":1,"params":{"clientInfo":{"name":"orca_usage_monitor","title":null,"version":"<plugin version>"},"capabilities":{"experimentalApi":false,"requestAttestation":false}}}`
2. `{"method":"initialized"}` (notification)
3. `{"method":"account/rateLimits/read","id":2,"params":{"excludeResetCreditDetails":true}}`
4. Ignore notifications (messages without the awaited `id`). Kill the process after the answer
   or on timeout (12 s).

Use `rateLimitsByLimitId.codex ?? rateLimits`. `primary` / `secondary` are
`{ usedPercent, windowDurationMins, resetsAt (epoch seconds) }`; map 300 min → `5h`,
10080 → `weekly`. `planType` → `plan`. `accountId`, `credits.balance` and
`rateLimitUpsell` are never read into the model.

**Version handling.** The app-server API is labelled experimental. The adapter reads
`codex --version` (cached per worker run), and treats 0.174.0 as the tested baseline:

- Version unparseable or below the baseline → skip app-server, use the fallback, `note`
  says why.
- JSON-RPC error `-32601` (method not found), a missing/invalid `rateLimits`, or a timeout →
  fallback, with `reason` recorded in diagnostics.
- Newer versions are tried; a schema mismatch degrades to the fallback, never to guessed data.

**Fallback: session snapshot.** The newest `rollout-*.jsonl` under
`$CODEX_HOME/sessions` (default `~/.codex/sessions`), read from the tail (last 512 KiB), last
line whose `type === 'event_msg'` and `payload.type === 'token_count'` with a
`payload.rate_limits` object (`used_percent`, `window_minutes`, `resets_at` seconds).
`observedAt` is that line's `timestamp`, so freshness reflects when Codex last saw the limits,
not when we read the file. `confidence: 'fallback-snapshot'`. The same line's
`payload.info.total_token_usage` fills `SessionAnalytics` (analytics only).

### Claude Code: official status-line `rate_limits` only

Claude Code passes `rate_limits.five_hour` / `seven_day` (`used_percentage` 0–100,
`resets_at` epoch seconds) to its single `statusLine` command, and only for subscribers after
the first API response in a session. Orca already owns that slot
(`~/.orca/agent-hooks/claude-statusline.cmd`): it forwards the payload to Orca's internal hook
endpoint and deletes its temp file. Orca's plugin API exposes none of it.

Findings of the relay investigation:

- Claude Code documents one `statusLine` command; no chaining is documented.
- Any relay would have to replace that global setting with a wrapper around Orca's script,
  which edits configuration Orca manages and could break Orca's own agent status.
- Reading Orca's temp payload file or its internal endpoint is undocumented and racy.

So there is **no non-conflicting relay today**, and Claude quota is reported as
`unavailable` (`claude_relay_not_configured`). The adapter already contains the parser for
the official payload shape and reads a sanitized relay file
(`%LOCALAPPDATA%\orca-usage-monitor\claude-rate-limits.json`:
`{ "v": 1, "observedAt": <ms>, "rate_limits": { five_hour?, seven_day? } }`) if one ever
exists, so a future Orca-supported integration only has to produce that file. The private
OAuth usage endpoint is not used.

## Engine (`src/core/engine.ts`)

- **Background interval: 5 min** per provider. Because the plugin contributes a status-bar
  item, Orca keeps its worker running while the plugin is enabled, so the interval is the
  steady-state cost: each `agy usage` costs ~0.7 s CPU and ~175 MB peak, each Codex read
  ~0.2 s CPU, ~58 MB peak and one request to OpenAI.
- **Panel open:** `usage.state` answers from cache at once and then refreshes any provider whose
  last attempt is older than 60 s (`refreshIfOlderThan`). An open panel therefore causes at
  most one check per provider per minute.
- **Agent completion (`agent:read`):** `agent.status.changed` events whose state is `done` start
  a 15 s debounce timer; when it fires, the same `refreshIfOlderThan(60 s)` runs. A burst of
  events gives one refresh, and nothing from the payload is stored.
- **Single-flight:** at most one fetch per provider at a time; concurrent requests from the
  panel, events and timers share the same in-flight fetch.
- **Manual refresh:** honoured at most once per 30 s per provider (respects provider limits).
- **Backoff:** after a failure, retry after 5 min, doubling to a 30 min cap; reset on success.
- **Cache:** the last good snapshot per provider persists in `orca.storage` (`cache.v1`), so a
  worker restart shows the previous values, marked by age.
- **Error handling:** a failed refresh keeps the last good snapshot (it ages into `stale`) and
  records the reason in diagnostics. It never invents values.

### Freshness and expiry

- `fresh` while `now − observedAt ≤ 2 × interval` (10 min); `stale` after that; `unknown` with no
  snapshot. A fallback snapshot can be `stale` the moment it is read.
- **Expired windows:** when `resetsAt ≤ now`, the window is returned with `usedPct: null`,
  `expired: true`. An expired percentage is never displayed.

## Presentation (`src/core/summary.ts`)

Pure functions shared by the panel and the status bar:

- **Remaining** = `100 − usedPct`; idle windows count as 100% available; expired or unknown
  windows have no value. Percentages are floored (83.8 → "83%"), so remaining quota is never
  overstated.
- **Headline** per provider = the window in use with the lowest remaining quota (the one that
  will stop you first). A never-used bucket (`idle`, e.g. Antigravity's Claude/GPT group while
  only Gemini is used) cannot be the headline unless no window is in use; the status-bar
  tooltip then says "not started".
- **Tones:** warning at ≤ 20% left, danger at ≤ 5% left; otherwise neutral.
- **Condition** labels: Loading, Live, Cached (last fetch failed), Stale, Last known (Codex
  session fallback), Unavailable, Error.

## Status bar

One item (`quota`), e.g. `Codex 82% · Antigravity 83%`:

- only providers with a current value appear; a stale value is prefixed with `~`;
  unavailable providers (Claude today) are listed in the tooltip, not the text;
- tone and icon follow the lowest remaining value (warning icon at ≤ 20%);
- the worker re-derives the item every 60 s **without fetching** so a window that resets or a
  value that goes stale between fetches is never shown as current, and calls
  `statusBar.update` only when the text, tone, tooltip or icon changed;
- pressing it runs `usage.toggleSidebar`, a declarative command bound to Orca's built-in
  `sidebar.right.toggle`. Orca has no API to open one specific plugin panel, so this opens (or
  closes) the right sidebar where the Usage panel lives.

## Panel

A components panel (Orca draws native controls, so light/dark themes, type and focus come from
Orca). Per provider: name, condition badge when not live, headline "% left", a thin tone-aware
bar (Orca's `Progress` has no tone, so a nearly exhausted window would draw in the success
colour; the bar is a 2 px `Box` whose solid tone border fills it, because tone backgrounds are
only tints and a taller bar looked hollow in the light theme), the headline window and its reset countdown, and a collapsible "<Provider> details"
with every window (grouped by Antigravity model group), source, confidence, plan, CLI version
and last check time. Providers with data come first. Refresh is an icon button disabled for
30 s after use, matching the worker's manual limit.

## Panel ↔ worker protocol (`src/protocol.ts`)

| Request | Input | Output |
|---|---|---|
| `usage.state` | — | `UsageState` (cached; refreshes providers older than 60 s) |
| `usage.refresh` | `{ provider?: ProviderId }` | `UsageState` after the refresh (rate-limited) |

Event `usage.changed` (`UsageState`) is posted to open panels after any provider changes.

## Verification (2026-12-06, Orca 1.4.291, Windows)

A live `usage.refresh` through the real worker took about 3.4 s end to end:

| Provider | Result | Fetch time |
|---|---|---|
| Antigravity | `ok`, `official`, 4 windows (2 idle) | ~2.7 s |
| Codex 0.174.0 | `ok`, `official-experimental` via app-server, 5-hour + weekly | ~0.4 s |
| Claude Code | `unavailable` (`claude_relay_not_configured`) | ~15 ms |

Steady-state overhead (0.2.0, 2026-12-06): measured over 620 s, i.e. two 5-minute refresh
cycles, with no panel open and no agent activity:

| Measure | Value |
|---|---|
| Average CPU, worker + child processes | **0.31 % of one core** |
| Worker CPU (timers, parsing, status-bar re-checks) | 47 ms |
| Child runs / CPU | 4 (`agy` ×2, `codex` ×2) / 1.9 s |
| Plugin host process (Orca's Node host for the worker) | 147 MB resident, flat |
| Peak per check (transient `agy` process) | ~180 MB for ~2.5 s |

At the original 60 s interval the same checks would cost about 1.5 % of a core, five times as
much. In a development folder, Orca reloads the worker whenever a file in the folder changes,
and each reload refreshes all providers once.

No app-server process was left running afterwards. The plugin log was empty, and the stored
cache held no account data.

## Out of scope so far

Quota-aware routing, and any Claude integration until Orca or Claude Code offers a supported
way to share status-line `rate_limits` without replacing Orca's status line.
