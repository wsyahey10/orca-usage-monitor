# Agent instructions

Native Orca plugin (`trusted-worker`) that monitors Claude Code, Codex and Antigravity
subscription quota. Read `docs/ARCHITECTURE.md` before changing behaviour; it is the spec.

## Commands

```sh
orca plugin validate . --json   # manifest + literal host calls
orca plugin test . --json       # all src/**/*.test.ts(x), Node, orca/testing
orca plugin check . --json      # renders the panel with the worker per src/panel.check.ts
```

```sh
npm ci                # dev-only: typescript + @types/node (pinned)
npm run typecheck     # tsc -p . --noEmit, must exit 0
```

There is no build step and no runtime npm dependency: Orca transpiles the sources. Add only pinned
dev dependencies; `node_modules/` is gitignored but counts toward the dev plugin's 50 MiB limit.

## Rules

- Child processes only through `src/core/exec.ts` (`shell: false`, fixed argv, timeout, output
  cap). Never call `.cmd`/`.ps1` shims; resolve native binaries in `src/core/binaries.ts`.
- Never read, copy, log, store or post credentials, auth files, account ids, emails or credit
  balances. Parse provider output in memory and keep only the normalized fields in
  `src/core/model.ts`.
- Official sources only. Do not call private endpoints (for example Anthropic's OAuth usage
  endpoint) and do not trigger model inference to obtain quota.
- Quota and token analytics stay separate. Never estimate quota from tokens. Never show an
  expired or invented percentage: unknown is a valid answer.
- `orca.log` and diagnostics carry reason codes and durations only, never process output.
- Tests use synthetic fixtures in `src/**/__fixtures__/` or inline objects; no real account data.
- Do not import code from GPL-licensed projects.
- Keep files small and typed; strict TypeScript against `.orca/types` (generated, gitignored).

## Orca workers

Start supervised workers in this project only with
`--worktree identity:wt2:local:db671196-7da6-45a1-b0f1-c855d0c15c2d`; a local hook enforces it.
Codex workers: put `--type worker_done` immediately after `orchestration send`.
