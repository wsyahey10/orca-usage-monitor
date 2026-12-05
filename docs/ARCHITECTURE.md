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

- **Intervals:** Antigravity 60 s, Codex 60 s, Claude 60 s (file read only).
- **Lazy start:** refreshes run while the worker is alive; the worker starts on the first
  panel request. A panel request returns cached state immediately and triggers any due refresh.
- **Single-flight:** at most one fetch per provider at a time.
- **Manual refresh:** honoured at most once per 30 s per provider (respects provider limits).
- **Backoff:** after a failure, retry after 5 min, doubling to a 30 min cap; reset on success.
- **Cache:** the last good snapshot per provider persists in `orca.storage` (`cache.v1`), so a
  worker restart shows the previous values, marked by age.
- **Error handling:** a failed refresh keeps the last good snapshot (it ages into `stale`) and
  records the reason in diagnostics. It never invents values.

### Freshness and expiry

- `fresh` while `now − observedAt ≤ 2 × interval`; `stale` after that; `unknown` with no
  snapshot. A fallback snapshot can be `stale` the moment it is read.
- **Expired windows:** when `resetsAt ≤ now`, the window is returned with `usedPct: null`,
  `expired: true`. An expired percentage is never displayed.

## Panel ↔ worker protocol (`src/protocol.ts`)

| Request | Input | Output |
|---|---|---|
| `usage.state` | — | `UsageState` (cached; triggers due refreshes) |
| `usage.refresh` | `{ provider?: ProviderId }` | `UsageState` after the refresh (rate-limited) |

Event `usage.changed` (`UsageState`) is posted to open panels after any provider changes.

## Verification (2026-12-06, Orca 1.4.291, Windows)

A live `usage.refresh` through the real worker took about 3.4 s end to end:

| Provider | Result | Fetch time |
|---|---|---|
| Antigravity | `ok`, `official`, 4 windows (2 idle) | ~2.7 s |
| Codex 0.174.0 | `ok`, `official-experimental` via app-server, 5-hour + weekly | ~0.4 s |
| Claude Code | `unavailable` (`claude_relay_not_configured`) | ~15 ms |

No app-server process was left running afterwards. The plugin log was empty, and the stored
cache held no account data.

## Out of scope for this phase

Final dashboard design, status-bar items, agent-event-driven refresh (needs the `agent:read`
capability and a new approval), and quota-aware routing.
