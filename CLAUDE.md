@AGENTS.md

Claude-specific: Claude quota comes only from Claude Code's official status-line `rate_limits`.
Do not change `~/.claude/settings.json` `statusLine` (Orca owns it) and do not use the private
OAuth usage endpoint. See `docs/ARCHITECTURE.md` → Claude Code.
