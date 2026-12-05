import { atom, Badge, Button, Heading, plugin, read, RelativeTime, Row, set, Stack, Text,
  type PanelContext } from 'orca'
import type {} from './protocol'
import type { ProviderId, QuotaWindow, UsageState } from './core/model'

const usage = atom<UsageState | null>(null)
const failed = atom(false)
const names: Record<ProviderId, string> = {
  claude: 'Claude Code', codex: 'Codex', antigravity: 'Antigravity'
}

async function refresh() {
  try {
    set(usage, await plugin.request('usage.refresh', {}))
    set(failed, false)
  } catch {
    set(failed, true)
  }
}

export function setup(ctx: PanelContext): void {
  let receivedEvent = false
  ctx.subscriptions.push(plugin.on('usage.changed', (state) => {
    receivedEvent = true
    set(usage, state)
  }))
  void plugin.request('usage.state').then((state) => {
    if (!receivedEvent && !ctx.signal.aborted) set(usage, state)
  }, () => {
    if (!ctx.signal.aborted) set(failed, true)
  })
}

function Window({ window }: { window: QuotaWindow }) {
  const detail = window.expired ? 'expired' : window.idle ? 'not started'
    : window.usedPct === null ? 'unknown' : window.usedPct + '% used'
  return (
    <Row gap="xs">
      <Text>{window.label} {detail}</Text>
      {!window.expired && !window.idle && window.resetsAt !== null && <Row gap="xs">
        <Text muted>· resets</Text>
        <RelativeTime at={window.resetsAt} />
      </Row>}
    </Row>
  )
}

export default function Panel() {
  const state = read(usage)
  return (
    <Stack gap="md">
      <Row justify="between">
        <Heading>Usage Monitor</Heading>
        <Button onPress={refresh}>Refresh</Button>
      </Row>
      {read(failed) && <Text>Could not load usage.</Text>}
      {!state && !read(failed) && <Text muted>Loading usage…</Text>}
      {state?.providers.map(({ provider, snapshot, freshness }) => (
        <Stack key={provider} gap="xs">
          <Row justify="between">
            <Heading>{names[provider]}</Heading>
            <Badge>{freshness}</Badge>
          </Row>
          {snapshot?.windows.map((window) => <Window key={window.id} window={window} />)}
          {snapshot && <Text muted size="xs">{snapshot.source}{snapshot.confidence && ' · ' + snapshot.confidence}</Text>}
          {snapshot?.status !== 'ok' && <Text muted>{snapshot?.reason ?? 'unknown'}</Text>}
          {snapshot?.note && <Text muted size="xs">{snapshot.note}</Text>}
        </Stack>
      ))}
    </Stack>
  )
}
