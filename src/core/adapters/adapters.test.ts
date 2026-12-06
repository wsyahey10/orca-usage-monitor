import { assert, test } from 'orca/testing'
import { runJsonRpc } from '../exec'
import { parseAgyUsage } from './antigravity'
import { parseClaudeRateLimits, createClaudeAdapter } from './claude'
import { createCodexAdapter, parseCodexRateLimits, parseCodexSessionTail } from './codex'

const time = Date.parse('2030-01-01T00:00:00Z')
const primary = { used_percent: 27, window_minutes: 300, resets_at: time / 1000 + 180 }

test('JSON-RPC waits for initialization, ignores notifications, and enforces the stdout cap', async () => {
  const server = `
    let pending = ''
    let initialized = false
    process.stdin.setEncoding('utf8').on('data', (chunk) => {
      pending += chunk
      let end
      while ((end = pending.indexOf(String.fromCharCode(10))) >= 0) {
        const message = JSON.parse(pending.slice(0, end))
        pending = pending.slice(end + 1)
        if (message.method === 'initialize') {
          console.log(JSON.stringify({ id: 2, method: 'notification' }))
          console.log(JSON.stringify({ id: 1, result: {} }))
        }
        if (message.method === 'initialized') initialized = true
        if (message.method === 'read') console.log(JSON.stringify({ id: 2, result: initialized }))
      }
    })
  `
  const requests = [{ id: 1, method: 'initialize' }, { method: 'initialized' }, { id: 2, method: 'read' }]
  assert.deepEqual(await runJsonRpc(process.execPath, ['-e', server], requests, { timeoutMs: 3000 }),
    { ok: true, result: true })
  assert.deepEqual(await runJsonRpc(process.execPath, ['-e', server], requests, { timeoutMs: 3000, maxBytes: 12 }),
    { ok: false, error: 'output_too_large' })
})

function event(used: number) {
  return JSON.stringify({ timestamp: new Date(time).toISOString(), type: 'event_msg',
    payload: { type: 'token_count', rate_limits: { primary: { ...primary, used_percent: used } },
      info: { total_token_usage: { input_tokens: 14, cached_input_tokens: 2,
        output_tokens: 4, reasoning_output_tokens: 1, total_tokens: 18 } } } })
}

test('Antigravity handles idle windows and rejects a failed command', () => {
  const snapshot = parseAgyUsage({ status: 'SUCCESS', usage: { tokens: 200 }, command: {
    data: { groups: [{ name: 'Gemini', buckets: [
      { id: 'a', window: '5h', remaining_fraction: 1, reset_time: '1970-01-01T00:00:00Z' },
      { id: 'b', window: 'weekly', remaining_fraction: -0.2, reset_time: '2030-01-01T00:00:00Z' }
    ] }] }
  } }, time)
  assert.deepEqual(snapshot.windows[0], { id: 'a', label: 'Gemini · 5-hour', group: 'Gemini', kind: '5h',
    windowMinutes: 300, usedPct: 0, resetsAt: null, idle: true })
  assert.equal(snapshot.windows[1].usedPct, 100)
  assert.equal(snapshot.windows[1].group, 'Gemini')
  assert.equal(parseAgyUsage({ status: 'ERROR' }, time).reason, 'parse_failed')
})

test('Codex prefers Codex limits and accepts an absent secondary window', () => {
  const snapshot = parseCodexRateLimits({
    rateLimits: { primary: { usedPercent: 99 } },
    rateLimitsByLimitId: { codex: { primary: { usedPercent: 8.25, windowDurationMins: 300,
      resetsAt: time / 1000 }, planType: 'plus', accountId: 'synthetic-id', credits: { balance: 40 },
      rateLimitUpsell: { fake: true } } }
  }, time)
  assert.deepEqual(snapshot, { provider: 'codex', status: 'ok', source: 'codex-app-server',
    confidence: 'official-experimental', observedAt: time, fetchedAt: time, plan: 'plus',
    windows: [{ id: 'primary', label: '5-hour', kind: '5h',
      windowMinutes: 300, usedPct: 8.3, resetsAt: time }] })
})

test('Codex session parser takes the last matching event and skips malformed lines', () => {
  const result = parseCodexSessionTail([event(2), 'broken', event(27), 'truncated{'].join('\n'))
  assert.equal(result?.snapshot.windows[0].usedPct, 27)
  assert.equal(result?.snapshot.observedAt, time)
  assert.equal(result?.analytics?.totalTokens, 18)
  assert.equal(result?.analytics?.reasoningTokens, 1)
})

test('Codex falls back from method-not-found and caches its version', async () => {
  let calls = 0
  const adapter = createCodexAdapter({
    findBinary: () => 'synthetic-executable',
    exec: async () => {
      calls++
      return { ok: true, stdout: 'codex-cli 0.174.0', durationMs: 1 }
    },
    rpc: async (_file, args, messages, options) => {
      assert.deepEqual(args, ['app-server'])
      assert.deepEqual(messages.map((message) => message.method),
        ['initialize', 'initialized', 'account/rateLimits/read'])
      assert.deepEqual(messages[2].params, { excludeResetCreditDetails: true })
      assert.equal(options?.timeoutMs, 12_000)
      return { ok: false, error: 'method_unavailable' }
    },
    readTail: async () => event(27)
  })
  const result = await adapter.fetch({ now: () => time + 1 })
  await adapter.fetch({ now: () => time + 2 })
  assert.equal(calls, 1)
  assert.equal(result.cliVersion, '0.174.0')
  assert.equal(result.snapshot.reason, 'method_unavailable')
  assert.equal(result.snapshot.confidence, 'fallback-snapshot')
  assert.equal(result.snapshot.fetchedAt, time + 1)
})

test('Codex keeps schema plan names and drops free-form text', () => {
  const plan = (planType: unknown) => parseCodexRateLimits({ rateLimits: { primary: { usedPercent: 1 }, planType } }, time).plan
  assert.equal(plan('self_serve_business_prolite'), 'self_serve_business_prolite')
  assert.equal(plan('Someone <x@example.test>'), null)
})

test('Codex retries the version check after a failed read', async () => {
  let calls = 0
  const adapter = createCodexAdapter({
    findBinary: () => 'synthetic-executable',
    exec: async () => (++calls === 1
      ? { ok: false, stdout: '', error: 'timeout', durationMs: 1 }
      : { ok: true, stdout: 'codex-cli 0.174.0', durationMs: 1 }),
    rpc: async () => ({ ok: false, error: 'method_unavailable' }),
    readTail: async () => ''
  })
  assert.equal((await adapter.fetch({ now: () => time })).snapshot.reason, 'unsupported_version')
  assert.equal((await adapter.fetch({ now: () => time })).cliVersion, '0.174.0')
  assert.equal(calls, 2)
})

test('Claude parses whichever windows the relay reports', async () => {
  const result = parseClaudeRateLimits({ seven_day: { used_percentage: 42, resets_at: time / 1000 } }, time)
  assert.deepEqual(result.windows, [{ id: 'seven_day', kind: 'weekly', label: 'Weekly',
    windowMinutes: 10080, usedPct: 42, resetsAt: time }])
  assert.deepEqual(parseClaudeRateLimits({}, time).windows, [])
  const relay = createClaudeAdapter({ platform: 'win32', env: { LOCALAPPDATA: 'synthetic' },
    read: async () => { throw Object.assign(new Error(), { code: 'ENOENT' }) } })
  const absent = await relay.fetch({ now: () => time })
  assert.equal(absent.snapshot.status, 'unavailable')
  assert.equal(absent.snapshot.reason, 'claude_relay_not_configured')
})
