# Phase 5 design: quota-aware agent routing

Status: **proposal, not implemented.** Builds on the installed 0.2.0 engine. Nothing here may
weaken the rules in `AGENTS.md`: official sources only, no credentials, quota never estimated
from tokens, unknown stays unknown, and no new capability without an explicit approval.

## Goal

When work is about to go to an agent, prefer the agent whose subscription quota can absorb it,
explain why, and never block or redirect work on data that is unknown, stale or invented.
Monitoring and routing never run a model.

## What Orca offers (host API, verified in `.orca/types`)

| Surface | Use for routing | Needs |
|---|---|---|
| Engine state (`usage.state`) | Input to every decision | nothing new |
| Panel + status bar | Show the recommendation and its reasons | nothing new |
| `agents.list`, `agent.status.changed` | Which agents run where, when they finish | `agent:read` (already granted) |
| Hook `agent.launch.before` `{ agent, workspaceId, command, env }` | Check a launch from any launcher (tab, CLI, automation, orchestration); may `deny` with a reason, or rewrite `command`/`env` | `contributes.hooks` + new approval |
| Host call `agent.launch` `{ workspaceId, agent, prompt? }` | "Launch with the best agent" command | new capability + approval |
| Hook `agent.prompt.before` | Not used: it carries prompt text | — |

Two hard limits from the API: a hook must answer within **2 s** (past that Orca carries on and
logs it), and the hook event includes `env`, which can hold secrets.

## Architecture

```
providers ─► engine (0.2.0, unchanged) ─► UsageState
                                            │
                     policy (storage:own) ─►│
                                            ▼
                         src/core/routing.ts  route(state, request, policy, now) → Decision
                                            │   (pure, shared by worker and panel, unit-tested)
              ┌─────────────────────────────┼──────────────────────────────┐
              ▼                             ▼                              ▼
     panel "Recommended"          5b: launch guard hook          5c: launch command
     + status-bar tooltip         (answers from cache only)      (user gesture → agent.launch)
```

### Decision function

`route()` is pure and synchronous, like `summary.ts`:

- **Input:** `UsageState`; a request `{ candidates: AgentId[], modelGroup? }`; a policy
  `{ preference: AgentId[], reservePct (default 10), hysteresisPct (default 15), mode: 'advise' | 'warn' | 'deny' }`;
  `now`.
- **Per candidate:**
  - **Eligible:** a current value, `status: 'ok'`, not expired, and headline remaining above
    `reservePct`. The headline uses the same rule as 0.2.0: the most limiting window *in use*.
  - **Antigravity:** the relevant model group decides. Gemini work is judged on the Gemini
    group; Claude/GPT-through-Antigravity is judged on the Claude/GPT group, even when that
    group is idle (idle means 100% available, "not started").
  - **Unknown** (Claude today, a provider not installed, or a provider erroring with no last
    good value) is never treated as full or empty. It is listed as `unknown` and can only win
    as the user's explicit preference when nothing eligible is known.
  - **Stale** (the `~` value) ranks below fresh. Expired values are already withheld by the
    engine and count as unknown.
- **Rank:** first eligible fresh candidates in `preference` order; then eligible stale ones;
  then unknown ones. Inside a tier, prefer the larger headroom only when it beats the
  preference by more than `hysteresisPct`, so the choice does not flap between checks.
- **Output:** `{ agent | null, tier, reasons: ReasonCode[], perAgent: { agent, remaining | null, condition }[] }`.
  The reasons are fixed codes (`below_reserve`, `stale`, `unknown_quota`, `preferred`,
  `more_headroom`, `group_idle`), never free text from a provider.

### Phases

| Phase | Delivers | New permissions |
|---|---|---|
| **5a** | `routing.ts` + tests; a "Recommended: Codex · 83% left" line with reasons in the panel; policy stored in `storage:own` and edited in the panel | **none** |
| **5b** | `agent.launch.before` guard. Mode `warn`: a status-bar warning when an agent below the reserve is launched. Mode `deny`: refuses that launch, giving the reason and the recommended agent. Never rewrites `command` or swaps the agent. | `contributes.hooks` (approval) |
| **5c** | Command "Usage Monitor: Launch best agent": the person picks a workspace and types the prompt; the worker calls `agent.launch` with the chosen agent | `agent.launch` access (approval) |
| later | Orchestration coordinators read the recommendation before dispatching workers | to be designed |

Each later phase ships only after the previous one has run installed for a while.

## Rules carried into routing

- **Cache only in the hook path.** The guard answers from `engine.state()` within
  milliseconds. It never fetches, so a launch is never held up by `agy` or `codex`. A value
  that is stale or unknown at that moment means `advise`, never `deny`.
- **Fail open.** Any error, timeout or unknown in routing lets the launch through unchanged.
  Routing may only refuse a launch when it has a fresh value below the reserve and the person
  chose `deny` mode.
- **Nothing sensitive read or kept.** The hook reads only `agent` and `workspaceId`. `command`
  and `env` are never inspected, logged or stored. Prompts are never read.
- **Decision log:** the last 20 decisions as `{ at, agent, tier, reasons }` in `storage:own`,
  with no prompts, paths, workspace names or command lines.
- **No new polling.** Routing reuses the 0.2.0 refresh policy (5 min background, 60 s with the
  panel open, after agent completion). A launch event may call `refreshIfOlderThan(60 s)`
  *after* the hook has answered, so the next decision is fresher.
- Quota and token analytics stay separate. Routing never uses token counts.

## Testing

- **Unit:** `route()` against synthetic fixtures: every tier; reserve boundary (inclusive);
  hysteresis; an Antigravity idle group; Claude unknown; every provider unknown (returns
  `null`, fail open); stale against fresh.
- **Worker:** the hook answers well under 2 s from cache, passes on any throw, and never
  touches `command`/`env` (asserted through the mock host).
- **Panel:** the recommendation and its reasons render in every check scenario.
- **Live:** `orca plugin check` scenarios, then a dev-folder trial before any release.

## To verify before 5b/5c

1. The exact capability kinds for `contributes.hooks` and the `agent.launch` host call (run
   `orca plugin validate` on a branch). Their wording goes into the approval request.
2. The agent identifiers Orca uses for Claude Code, Codex and Antigravity in `agents.list` and
   `agent.launch.before`.
3. Whether a dev folder shadowing the installed plugin is acceptable for the 5b trial; it
   hides the installed copy while loaded.

## Decisions for the owner

- Reserve threshold (proposed 10%) and preference order (proposed Codex, Antigravity, Claude).
- Default 5b mode: `warn` (proposed) or `deny`.
- Whether Claude, whose quota is unknown, may be recommended at all.
