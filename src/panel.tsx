// Usage panel. Orca draws these components natively, so light/dark themes, typography and focus
// come from Orca itself. Every number shown comes from the worker; missing values say so.
import {
  atom, Badge, Box, Button, Callout, Collapsible, IconButton, KeyValue, plugin, read,
  RelativeTime, Row, Separator, set, Skeleton, Spinner, Stack, Text, type PanelContext
} from 'orca'
import type {} from './protocol'
import type { ProviderState, QuotaSnapshot, QuotaWindow, UsageState } from './core/model'
import {
  CONDITION_LABEL, conditionOf, formatPct, groupWindows, headline, PROVIDER_NAMES, remainingPct,
  toneFor, windowLabel, type ProviderCondition
} from './core/summary'

/** Manual refreshes are honoured once per 30 s per provider by the worker; the button matches. */
export const REFRESH_COOLDOWN_MS = 30_000

const usage = atom<UsageState | null>(null)
const failed = atom(false)
const refreshing = atom(false)
const coolingDown = atom(false)
let cooldownTimer: ReturnType<typeof setTimeout> | undefined

const SOURCE_NAMES: Record<QuotaSnapshot['source'], string> = {
  'agy-usage-cli': 'agy usage',
  'codex-app-server': 'Codex app-server',
  'codex-session-file': 'Codex session file',
  'claude-statusline': 'Claude status line',
  none: '—'
}

const CONFIDENCE_NAMES: Record<NonNullable<QuotaSnapshot['confidence']>, string> = {
  official: 'Official',
  'official-experimental': 'Official, experimental API',
  'fallback-snapshot': 'Last snapshot Codex saved'
}

/** Plain-language reasons. Never provider output. */
const REASONS: Record<string, string> = {
  claude_relay_not_configured:
    'Claude Code reports quota only to its status line, which Orca already uses. There is no supported way to share it yet.',
  not_installed: 'The CLI was not found on this machine.',
  not_signed_in: 'The CLI is not signed in.',
  timeout: 'The CLI did not answer in time.',
  exit_nonzero: 'The CLI exited with an error.',
  output_too_large: 'The CLI returned more output than expected.',
  spawn_failed: 'The CLI could not be started.',
  parse_failed: 'The CLI answered in a format this version does not understand.',
  unsupported_version: 'This CLI version is not supported yet.',
  method_unavailable: 'This CLI version does not offer quota data.',
  no_snapshot: 'No quota snapshot has been recorded yet.'
}

const BADGE_TONE: Partial<Record<ProviderCondition, 'neutral' | 'warning' | 'danger'>> = {
  cached: 'neutral',
  fallback: 'neutral',
  stale: 'warning',
  unavailable: 'neutral',
  error: 'danger'
}

async function load(): Promise<void> {
  try {
    set(usage, await plugin.request('usage.state'))
    set(failed, false)
  } catch {
    set(failed, true)
  }
}

export async function refresh(): Promise<void> {
  if (read(refreshing) || read(coolingDown)) return
  set(refreshing, true)
  set(coolingDown, true)
  if (cooldownTimer !== undefined) clearTimeout(cooldownTimer)
  cooldownTimer = setTimeout(() => set(coolingDown, false), REFRESH_COOLDOWN_MS)
  try {
    set(usage, await plugin.request('usage.refresh', {}))
    set(failed, false)
  } catch {
    set(failed, true)
  } finally {
    set(refreshing, false)
  }
}

export function setup(ctx: PanelContext): void {
  ctx.subscriptions.push(plugin.on('usage.changed', (state) => set(usage, state)))
  ctx.signal.addEventListener('abort', () => {
    if (cooldownTimer !== undefined) clearTimeout(cooldownTimer)
    cooldownTimer = undefined
  })
  void load()
}

/**
 * A thin remaining-quota bar. Orca's Progress has no tone, so a nearly exhausted window would still
 * draw in the success colour; this one follows the same restrained tones as the text. Decorative:
 * the percentage is always written next to it.
 */
function QuotaBar({ remaining }: { remaining: number }) {
  const tone = toneFor(remaining)
  const width = Math.max(0, Math.min(100, Math.round(remaining)))
  const fill = tone === 'neutral' ? 'accent' : tone
  // Tone backgrounds are only tints, but the tone border is solid. At 2 px the 1 px top and bottom
  // borders meet, so the fill is solid in both themes (taller, light mode showed a hollow outline).
  return (
    <Box height={2} radius="full" background="muted">
      {width > 0 && <Box height={2} width={`${width}%`} radius="full" border={fill} background={fill} />}
    </Box>
  )
}

/** Providers with data first, then unavailable or failing ones; otherwise the worker's order. */
function rank(state: ProviderState): number {
  const status = state.snapshot?.status
  return status === 'ok' ? 0 : status === 'error' ? 1 : status === 'unavailable' ? 2 : 1
}

function ResetText({ window }: { window: QuotaWindow }) {
  if (window.expired) return <Text muted size="xs">Reset passed, waiting for new data</Text>
  if (window.idle) return <Text muted size="xs">Not started</Text>
  if (window.resetsAt === null) return <Text muted size="xs">Reset time unknown</Text>
  return <Text muted size="xs">Resets <RelativeTime at={window.resetsAt} format="short" /></Text>
}

function WindowRow({ window }: { window: QuotaWindow }) {
  const remaining = remainingPct(window)
  const tone = toneFor(remaining)
  return (
    <Stack gap="xs">
      <Row justify="between" gap="sm">
        <Text size="sm">{windowLabel(window)}</Text>
        <Text size="sm" weight="medium" tone={tone === 'neutral' ? undefined : tone}>
          {remaining === null ? '—' : formatPct(remaining) + ' left'}
        </Text>
      </Row>
      {remaining !== null && <QuotaBar remaining={remaining} />}
      <ResetText window={window} />
    </Stack>
  )
}

function Details({ state }: { state: ProviderState }) {
  const { snapshot, diagnostics } = state
  const groups = groupWindows(snapshot?.windows ?? [])
  const items = [
    { label: 'Source', value: snapshot ? SOURCE_NAMES[snapshot.source] : '—' },
    { label: 'Confidence', value: snapshot?.confidence ? CONFIDENCE_NAMES[snapshot.confidence] : '—' },
    ...(snapshot?.plan ? [{ label: 'Plan', value: snapshot.plan[0].toUpperCase() + snapshot.plan.slice(1) }] : []),
    ...(diagnostics.cliVersion ? [{ label: 'CLI version', value: diagnostics.cliVersion, code: true }] : []),
    ...(diagnostics.lastDurationMs !== null ? [{ label: 'Last check', value: diagnostics.lastDurationMs + ' ms' }] : []),
    ...(diagnostics.consecutiveFailures > 0
      ? [{ label: 'Failed checks', value: diagnostics.consecutiveFailures, tone: 'warning' as const }] : [])
  ]
  return (
    <Collapsible title={PROVIDER_NAMES[state.provider] + ' details'}>
      <Stack gap="md">
        {groups.map(({ group, windows }) => (
          <Stack key={group ?? 'all'} gap="sm">
            {group && <Text size="xs" weight="semibold" muted>{group}</Text>}
            {windows.map((window) => <WindowRow key={window.id} window={window} />)}
          </Stack>
        ))}
        {snapshot?.observedAt != null && (
          <Text muted size="xs">Observed <RelativeTime at={Math.min(snapshot.observedAt, Date.now())} format="short" /></Text>
        )}
        <KeyValue items={items} />
      </Stack>
    </Collapsible>
  )
}

function ProviderSection({ state }: { state: ProviderState }) {
  const { snapshot } = state
  const condition = conditionOf(state)
  const top = headline(snapshot)
  const tone = toneFor(top?.remaining ?? null)
  const badgeTone = BADGE_TONE[condition]
  const reason = snapshot?.status !== 'ok' && snapshot?.reason ? REASONS[snapshot.reason] : undefined
  return (
    <Stack gap="sm">
      <Row justify="between" align="center" gap="sm">
        <Row gap="sm" align="center">
          <Text weight="semibold">{PROVIDER_NAMES[state.provider]}</Text>
          {badgeTone && <Badge tone={badgeTone}>{CONDITION_LABEL[condition]}</Badge>}
          {state.refreshing && <Spinner label={'Refreshing ' + PROVIDER_NAMES[state.provider]} labelHidden />}
        </Row>
        {top && (
          <Text weight="semibold" tone={tone === 'neutral' ? undefined : tone}>{formatPct(top.remaining)} left</Text>
        )}
      </Row>
      {condition === 'loading' && <Skeleton lines={2} label={'Loading ' + PROVIDER_NAMES[state.provider]} />}
      {top && (
        <>
          <QuotaBar remaining={top.remaining} />
          <Row justify="between" gap="sm" wrap>
            <Text muted size="xs">{top.window.label}</Text>
            <ResetText window={top.window} />
          </Row>
        </>
      )}
      {!top && snapshot?.status === 'ok' && (
        <Text muted size="sm">No current value. The last reported window has reset.</Text>
      )}
      {reason && <Text muted size="sm">{reason}</Text>}
      {snapshot?.note && snapshot.status === 'ok' && <Text muted size="xs">{snapshot.note}</Text>}
      {snapshot && snapshot.status !== 'unavailable' && <Details state={state} />}
    </Stack>
  )
}

export default function Panel() {
  const state = read(usage)
  const busy = read(refreshing)
  const cooling = read(coolingDown)
  const lastSuccess = state
    ? Math.max(0, ...state.providers.map((provider) => provider.diagnostics.lastSuccessAt ?? 0))
    : 0
  return (
    <Box padding="sm" gap="md">
      <Row justify="between" align="center">
        <Stack gap="none">
          <Text weight="semibold">Subscription quota</Text>
          <Text muted size="xs">
            {lastSuccess > 0
              ? <>Checked <RelativeTime at={Math.min(lastSuccess, Date.now())} format="short" /></>
              : 'Not checked yet'}
          </Text>
        </Stack>
        <IconButton
          icon="refresh"
          label="Refresh usage"
          tooltip={busy ? 'Refreshing…' : cooling ? 'Refreshed. Available again shortly.' : 'Refresh usage'}
          variant="ghost"
          disabled={busy || cooling}
          onPress={refresh}
        />
      </Row>
      {read(failed) && (
        <Callout tone="danger" title="Couldn’t reach the usage worker">
          <Stack gap="sm">
            <Text size="sm">Showing the last values received, if any.</Text>
            <Button size="sm" variant="outline" onPress={load}>Try again</Button>
          </Stack>
        </Callout>
      )}
      {!state && !read(failed) && <Skeleton lines={6} label="Loading usage" />}
      {state && [...state.providers].sort((a, b) => rank(a) - rank(b)).map((provider, index) => (
        <Stack key={provider.provider} gap="md">
          {index > 0 && <Separator />}
          <ProviderSection state={provider} />
        </Stack>
      ))}
    </Box>
  )
}
