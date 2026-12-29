import cp from 'node:child_process'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, hostError, mockHost, mountWorker, test, type MockHost } from 'orca/testing'
import type { JsonValue } from 'orca/host'
import type { OrcaWorkerApi } from 'orca/worker'
import * as main from './worker'
import { resetEnterpriseCache } from './api'

const realPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!
const ENV_KEYS = ['TRAECLI_HOME', 'TRAECLI_PATH', 'FAKE_TRAECLI_STATE', 'PATH', 'HOME', 'USERPROFILE', 'APPDATA'] as const
const RUNNER = `const fs = require('fs')
const cfg = JSON.parse(fs.readFileSync(process.env.FAKE_TRAECLI_STATE, 'utf8'))
if (cfg.stdout) process.stdout.write(cfg.stdout)
if (cfg.stderr) process.stderr.write(cfg.stderr)
if (cfg.writeCodeFile) {
  process.stdin.setEncoding('utf8')
  process.stdin.on('data', (chunk) => fs.appendFileSync(cfg.writeCodeFile, chunk))
  process.stdin.resume()
}
if (cfg.stayMs != null) setTimeout(() => process.exit(cfg.exitCode ?? 0), cfg.stayMs)
else process.exit(cfg.exitCode ?? 0)
`

type StatusCall = { id?: string; text: string; tooltip: string; tone: string; icon: string }

function lastStatus(host: MockHost, id = 'usage'): StatusCall | undefined {
  return (host.callsOf('statusBar.update') as StatusCall[]).filter((call) => call.id === id).at(-1)
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

async function waitFor(check: () => boolean, timeoutMs = 4000): Promise<void> {
  const started = Date.now()
  while (!check() && Date.now() - started < timeoutMs) await sleep(25)
  assert.ok(check(), 'condition not met in time')
}

async function waitForValue<T>(
  read: () => Promise<T> | T,
  predicate: (value: T) => boolean,
  timeoutMs = 5000
): Promise<T> {
  const started = Date.now()
  let value = await read()
  while (!predicate(value) && Date.now() - started < timeoutMs) {
    await sleep(40)
    value = await read()
  }
  assert.ok(predicate(value), 'condition not met in time')
  return value
}

async function withEnvAsync(
  patch: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>>,
  fn: () => Promise<void>
): Promise<void> {
  const saved = new Map<string, string | undefined>()
  for (const key of ENV_KEYS) saved.set(key, process.env[key])
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  try {
    await fn()
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
}

function nodeBin(dir: string, name: string, js: string): string {
  const script = join(dir, `${name}-main.js`)
  writeFileSync(script, js)
  if (realPlatform.value === 'win32') {
    const path = join(dir, `${name}.cmd`)
    writeFileSync(path, `@"${process.execPath}" "${script}" %*\r\n`)
    return path
  }
  const path = join(dir, name)
  writeFileSync(path, `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`)
  chmodSync(path, 0o755)
  return path
}

const fakeOrcaDir = mkdtempSync(join(tmpdir(), 'trae-usage-fake-orca-'))
const fakeOrcaBin = nodeBin(
  fakeOrcaDir,
  'orca',
  `process.stdout.write(JSON.stringify({ ok: true, result: { terminals: [], visualLayouts: [] } }))`
)
process.env.ORCA_CLI_COMMAND = fakeOrcaBin
process.on('exit', () => {
  try {
    rmSync(fakeOrcaDir, { recursive: true, force: true })
  } catch {
    // Best-effort cleanup.
  }
})

function enterpriseAuth(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    trae: {
      access_token: 'token-value-not-a-real-secret',
      user_id: '42',
      login_method: 'trae_tob_browser',
      expires_at: '2099-01-01T00:00:00.000Z',
      ...overrides
    }
  })
}

function patAuth(): string {
  return enterpriseAuth({ login_method: 'trae_pat' })
}

type CliOptions = {
  auth?: string
  age?: boolean
  cliState?: Record<string, unknown> | null
}

async function withCli(
  options: CliOptions,
  fn: (ctx: { home: string; bin: string }) => Promise<void>
): Promise<void> {
  const home = mkdtempSync(join(tmpdir(), 'trae-usage-worker-'))
  let bin: string
  let state: string | undefined
  if (options.cliState === null) {
    bin = join(home, realPlatform.value === 'win32' ? 'traecli.exe' : 'traecli')
    writeFileSync(bin, '')
    if (realPlatform.value !== 'win32') chmodSync(bin, 0o755)
  } else {
    state = join(home, 'cli-state.json')
    writeFileSync(state, JSON.stringify(options.cliState ?? { stayMs: 60000 }))
    bin = nodeBin(home, 'traecli', RUNNER)
  }
  if (options.auth != null) writeFileSync(join(home, 'auth.json'), options.auth)
  if (options.age) writeFileSync(join(home, 'traecli_auth.age'), 'encrypted')
  await withEnvAsync(
    { TRAECLI_HOME: home, TRAECLI_PATH: bin, FAKE_TRAECLI_STATE: state },
    async () => {
      try {
        await fn({ home, bin })
      } finally {
        await main.deactivate()
        await sleep(30)
        rmSync(home, { recursive: true, force: true })
      }
    }
  )
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

function okModel(money = 11.8): Response {
  return json({
    code: 0,
    user_usage_list: [
      {
        in_seat_detail: {
          chat_usage_details: [{ config_name: 'glm', display_name: 'GLM', total_cost_currency: money }]
        }
      }
    ]
  })
}

function okQuota(limit = 118): Response {
  return json({ code: 0, user_model_quota: { seat_pool_currency_quota: limit } })
}

function okInfo(name = 'Example Co'): Response {
  return json({ code: 0, Data: { TenantInfoBase: { TenantName: name } } })
}

function route(url: string): 'model' | 'quota' | 'info' | 'other' {
  if (url.endsWith('get_user_model_usage')) return 'model'
  if (url.endsWith('get_personal_quota')) return 'quota'
  if (url.endsWith('GetUserInfo')) return 'info'
  return 'other'
}

function defaultResponse(path: 'model' | 'quota' | 'info' | 'other'): Response {
  if (path === 'model') return okModel()
  if (path === 'quota') return okQuota()
  if (path === 'info') return okInfo()
  return json({ code: 0 })
}

function installFetch(
  handler: (url: string) => Response | Promise<Response>
): () => void {
  const original = globalThis.fetch
  globalThis.fetch = (async (input) => handler(String(input))) as typeof fetch
  return () => {
    globalThis.fetch = original
  }
}

test('asks for enterprise login when CLI is on PAT', async () => {
  await withCli({ auth: patAuth(), cliState: null }, async () => {
    const host = mockHost({ settings: { billingResetDay: 25 }, storage: { locale: 'en-US' } })
    const worker = await mountWorker(main, { host })
    const snapshot = await worker.request('usage.get')
    assert.equal(snapshot.status, 'needs-auth')
    assert.match(String(snapshot.reason), /personal access token/)
    assert.equal(JSON.stringify(snapshot).includes('token-value'), false)
    assert.equal(lastStatus(host)?.text, 'Trae Usage: Authorize')
    assert.equal(host.callsOf('notifications.show').length, 1)
    assert.deepEqual(worker.refusals, [])
  })
})

test('loads quota and model spend from an enterprise CLI login', async () => {
  const restoreFetch = installFetch((url) => defaultResponse(route(url)))
  try {
    await withCli({ auth: enterpriseAuth(), cliState: null }, async () => {
      const host = mockHost({ settings: { billingResetDay: 25 }, storage: { locale: 'zh-CN' } })
      const worker = await mountWorker(main, { host })
      const snapshot = await worker.request('usage.get')
      assert.equal(snapshot.status, 'ready')
      assert.equal(snapshot.quotaLimit, 118)
      assert.equal(snapshot.money, 11.8)
      assert.equal(snapshot.enterpriseName, 'Example Co')
      assert.equal(snapshot.entries[0]?.name, 'GLM')
      const stored = host.data().storage.snapshot as { money: number }
      assert.equal(stored.money, 11.8)
      const status = lastStatus(host)
      assert.match(status?.text ?? '', /^Trae 用量：10\.00%（剩余 90\.00%）$/)
      assert.equal(status?.tooltip, 'Example Co · ¥11.800 / ¥118')
      assert.equal(status?.tooltip.includes('GLM'), false)
      assert.equal(JSON.stringify(host.data()).includes('token-value'), false)
      assert.equal(await worker.command('traeUsage.refresh'), 'ready')
    })
  } finally {
    restoreFetch()
  }
})

test('reports every non-ready auth state in the status bar', async () => {
  const cases: Array<{ name: string; options: CliOptions; status: string; text: string; tooltip: string }> = [
    {
      name: 'missing cli',
      options: { cliState: null },
      status: 'missing-cli',
      text: 'Trae Usage: CLI missing',
      tooltip: 'Trae CLI is not installed.'
    },
    {
      name: 'encrypted',
      options: { age: true, cliState: null },
      status: 'encrypted',
      text: 'Trae Usage: Authorize',
      tooltip: 'This Trae CLI login is stored encrypted and cannot be read.'
    },
    {
      name: 'expired',
      options: { auth: enterpriseAuth({ expires_at: '2020-01-01T00:00:00.000Z' }), cliState: null },
      status: 'needs-auth',
      text: 'Trae Usage: Authorize',
      tooltip: 'The Trae CLI enterprise login has expired.'
    },
    {
      name: 'unsupported',
      options: { auth: enterpriseAuth({ login_method: 'trae_lt' }), cliState: null },
      status: 'needs-auth',
      text: 'Trae Usage: Authorize',
      tooltip: 'Trae CLI is not signed in with enterprise browser login.'
    },
    {
      name: 'logged out',
      options: { auth: '{}', cliState: null },
      status: 'needs-auth',
      text: 'Trae Usage: Authorize',
      tooltip: 'Trae CLI is not signed in.'
    }
  ]
  for (const item of cases) {
    if (item.status === 'missing-cli') {
      const empty = mkdtempSync(join(tmpdir(), 'trae-usage-no-cli-'))
      try {
        await withEnvAsync(
          {
            TRAECLI_HOME: empty,
            TRAECLI_PATH: undefined,
            PATH: empty,
            HOME: empty,
            USERPROFILE: empty,
            APPDATA: undefined
          },
          async () => {
            const host = mockHost({ settings: { billingResetDay: 25 }, storage: { locale: 'en-US' } })
            const worker = await mountWorker(main, { host })
            const snapshot = await worker.request('usage.get')
            assert.equal(snapshot.status, item.status, item.name)
            assert.equal(snapshot.reason, item.tooltip, item.name)
            const status = lastStatus(host)
            assert.equal(status?.text, item.text, item.name)
            assert.equal(status?.tooltip, item.tooltip, item.name)
            assert.equal(status?.tone, 'warning', item.name)
            assert.equal(status?.icon, 'warning', item.name)
            assert.equal(host.callsOf('notifications.show').length, 0, item.name)
          }
        )
      } finally {
        await main.deactivate()
        rmSync(empty, { recursive: true, force: true })
      }
      continue
    }
    await withCli(item.options, async () => {
      const host = mockHost({ settings: { billingResetDay: 25 }, storage: { locale: 'en-US' } })
      const worker = await mountWorker(main, { host })
      const snapshot = await worker.request('usage.get')
      assert.equal(snapshot.status, item.status, item.name)
      assert.equal(snapshot.reason, item.tooltip, item.name)
      const status = lastStatus(host)
      assert.equal(status?.text, item.text, item.name)
      assert.equal(status?.tooltip, item.tooltip, item.name)
      assert.equal(status?.tone, 'warning', item.name)
      assert.equal(status?.icon, 'warning', item.name)
    })
  }
})

test('restores valid stored snapshots and ignores malformed ones', async () => {
  const valid = {
    enterpriseName: 'Stored Co',
    cycle: { startAt: 1, resetAt: 2 },
    quotaLimit: 118,
    money: 42,
    entries: [{ name: 'GLM', money: 42 }],
    updatedAt: 123
  }
  const cases: Array<{
    name: string
    value: JsonValue
    expected: { money: number | null; entries: number; enterprise: string | null }
  }> = [
    { name: 'valid', value: valid as unknown as JsonValue, expected: { money: 42, entries: 1, enterprise: 'Stored Co' } },
    { name: 'null', value: null, expected: { money: null, entries: 0, enterprise: null } },
    { name: 'array', value: [], expected: { money: null, entries: 0, enterprise: null } },
    { name: 'string', value: 'nope', expected: { money: null, entries: 0, enterprise: null } },
    { name: 'missing updatedAt', value: {}, expected: { money: null, entries: 0, enterprise: null } },
    {
      name: 'missing quota',
      value: { updatedAt: 1 },
      expected: { money: null, entries: 0, enterprise: null }
    },
    {
      name: 'missing money',
      value: { updatedAt: 1, quotaLimit: 1 },
      expected: { money: null, entries: 0, enterprise: null }
    },
    {
      name: 'bad cycle type',
      value: { updatedAt: 1, quotaLimit: 1, money: 1, cycle: 'x' },
      expected: { money: null, entries: 0, enterprise: null }
    },
    {
      name: 'array cycle',
      value: { updatedAt: 1, quotaLimit: 1, money: 1, cycle: [] },
      expected: { money: null, entries: 0, enterprise: null }
    },
    {
      name: 'missing start',
      value: { updatedAt: 1, quotaLimit: 1, money: 1, cycle: {} },
      expected: { money: null, entries: 0, enterprise: null }
    },
    {
      name: 'bad reset',
      value: { updatedAt: 1, quotaLimit: 1, money: 1, cycle: { startAt: 1, resetAt: 'x' } },
      expected: { money: null, entries: 0, enterprise: null }
    },
    {
      name: 'entries not array',
      value: { ...valid, entries: 'bad', enterpriseName: 7 },
      expected: { money: 42, entries: 0, enterprise: null }
    },
    {
      name: 'malformed entries',
      value: {
        ...valid,
        entries: [null, 'x', [], { name: 1, money: 2 }, { name: 'A', money: 'bad' }, { name: 'B', money: 2 }]
      },
      expected: { money: 42, entries: 1, enterprise: 'Stored Co' }
    }
  ]
  for (const item of cases) {
    await withCli({ auth: patAuth(), cliState: null }, async () => {
      const host = mockHost({ settings: { billingResetDay: 25 }, storage: { locale: 'en-US', snapshot: item.value } })
      const worker = await mountWorker(main, { host })
      const snapshot = await worker.request('usage.get')
      assert.equal(snapshot.status, 'needs-auth', item.name)
      assert.equal(snapshot.money, item.expected.money, item.name)
      assert.equal(snapshot.entries.length, item.expected.entries, item.name)
      assert.equal(snapshot.enterpriseName, item.expected.enterprise, item.name)
      assert.equal(
        snapshot.reason,
        'Trae CLI is signed in with a personal access token, which cannot query usage.',
        item.name
      )
    })
  }
})

test('adjusts status bar tones for high usage and clips a long tooltip', async () => {
  const state: { money: number; quota: number; info: string | null } = { money: 95, quota: 100, info: 'Example Co' }
  const restoreFetch = installFetch((url) => {
    const path = route(url)
    if (path === 'model') return okModel(state.money)
    if (path === 'quota') return okQuota(state.quota)
    if (path === 'info') return state.info ? okInfo(state.info) : json({ code: 0, Data: {} })
    return json({ code: 0 })
  })
  try {
    await withCli({ auth: enterpriseAuth(), cliState: null }, async () => {
      const host = mockHost({ settings: { billingResetDay: 25 }, storage: { locale: 'en-US' } })
      const worker = await mountWorker(main, { host })
      assert.equal(lastStatus(host)?.tone, 'danger')
      assert.match(lastStatus(host)?.text ?? '', /95\.00%/)
      state.money = 75
      await worker.request('usage.refresh')
      await waitFor(() => lastStatus(host)?.tone === 'warning')
      assert.match(lastStatus(host)?.text ?? '', /75\.00%/)
      state.money = 50
      state.info = null
      await worker.request('usage.refresh')
      await waitFor(() => lastStatus(host)?.tone === 'neutral')
      assert.match(lastStatus(host)?.text ?? '', /50\.00%/)
      assert.equal(lastStatus(host)?.tooltip.startsWith('/'), false)
      state.info = 'A'.repeat(300)
      state.money = 1
      resetEnterpriseCache()
      await worker.request('usage.refresh')
      await waitFor(() => (lastStatus(host)?.tooltip.length ?? 0) === 256)
      assert.ok((lastStatus(host)?.tooltip ?? '').endsWith('…'))
    })
  } finally {
    restoreFetch()
  }
})

test('handles retryable, stale and auth refresh failures plus non-Error throws', async () => {
  let mode: 'error' | 'auth' = 'error'
  const restoreFetch = installFetch((url) => {
    const path = route(url)
    if (path === 'model') {
      if (mode === 'error') return json({}, 500)
      return json({ code: 30017 })
    }
    return defaultResponse(path)
  })
  try {
    await withCli({ auth: enterpriseAuth(), cliState: null }, async () => {
      const host = mockHost({ settings: { billingResetDay: 25 }, storage: { locale: 'en-US' } })
      const worker = await mountWorker(main, { host })
      const failed = await worker.request('usage.get')
      assert.equal(failed.status, 'error')
      assert.match(String(failed.error), /Model usage request returned HTTP 500/)
      assert.equal(lastStatus(host)?.text, 'Trae Usage: Unavailable')
      assert.equal(lastStatus(host)?.tone, 'danger')
      assert.equal(lastStatus(host)?.icon, 'error')
      assert.match(lastStatus(host)?.tooltip ?? '', /HTTP 500/)
      mode = 'auth'
      const auth = await worker.request('usage.refresh')
      assert.equal(auth.status, 'needs-auth')
      assert.match(String(auth.reason), /not available for this CLI login/)
    })

    const restoreStaleFetch = installFetch((url) => {
      const path = route(url)
      if (path === 'model') return json({}, 500)
      return defaultResponse(path)
    })
    try {
      const stored = {
        enterpriseName: 'Stored Co',
        cycle: { startAt: 1, resetAt: 2 },
        quotaLimit: 118,
        money: 59,
        entries: [{ name: 'GLM', money: 59 }],
        updatedAt: 123
      }
      await withCli({ auth: enterpriseAuth(), cliState: null }, async () => {
        const host = mockHost({ settings: { billingResetDay: 25 }, storage: { locale: 'en-US', snapshot: stored } })
        const worker = await mountWorker(main, { host })
        const snapshot = await worker.request('usage.get')
        assert.equal(snapshot.status, 'stale')
        assert.equal(snapshot.money, 59)
        assert.equal(lastStatus(host)?.tone, 'warning')
        assert.match(lastStatus(host)?.text ?? '', /50\.00%/)
      })
    } finally {
      restoreStaleFetch()
    }

    const originalFetch = globalThis.fetch
    let thrown: unknown = new Error('boom')
    globalThis.fetch = (async () => ({
      text: async () => {
        throw thrown
      }
    })) as unknown as typeof fetch
    try {
      await withCli({ auth: enterpriseAuth(), cliState: null }, async () => {
        const host = mockHost({ settings: { billingResetDay: 25 }, storage: { locale: 'en-US' } })
        const worker = await mountWorker(main, { host })
        assert.equal((await worker.request('usage.get')).error, 'boom')
        thrown = 'plain failure'
        const plain = await worker.request('usage.refresh')
        assert.equal(plain.error, 'Usage refresh failed.')
        assert.equal(lastStatus(host)?.text, 'Trae Usage: Unavailable')
      })
    } finally {
      globalThis.fetch = originalFetch
    }
  } finally {
    restoreFetch()
  }
})

test('retries a stale status within two minutes so a restored network clears the warning', async () => {
  const realSetTimeout = globalThis.setTimeout
  const delays: number[] = []
  globalThis.setTimeout = ((handler: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
    if ((ms ?? 0) >= 1000) {
      delays.push(ms ?? 0)
      return 123 as unknown as ReturnType<typeof setTimeout>
    }
    return realSetTimeout(handler as () => void, ms, ...args)
  }) as typeof setTimeout
  const restoreFetch = installFetch(() => {
    throw new Error('network is down')
  })
  try {
    const stored = {
      enterpriseName: 'Stored Co',
      cycle: { startAt: 1, resetAt: 2 },
      quotaLimit: 118,
      money: 59,
      entries: [{ name: 'GLM', money: 59 }],
      updatedAt: 123
    }
    await withCli({ auth: enterpriseAuth(), cliState: null }, async () => {
      const host = mockHost({ settings: { billingResetDay: 25 }, storage: { locale: 'en-US', snapshot: stored } })
      await mountWorker(main, { host })
      assert.equal(lastStatus(host)?.tone, 'warning')
      assert.ok(delays.length >= 1)
      assert.ok((delays.at(-1) ?? 0) <= 2 * 60 * 1000)
    })
  } finally {
    restoreFetch()
    globalThis.setTimeout = realSetTimeout
  }
})

test('shares one in-flight refresh and ignores notification failures', async () => {
  let calls = 0
  let release: (() => void) | null = null
  let gate: Promise<void> | null = null
  let gated = false
  let mode: 'ready' | 'auth' = 'ready'
  const restoreFetch = installFetch(async (url) => {
    calls += 1
    const path = route(url)
    if (mode === 'auth') {
      if (path === 'model') return json({ code: 30017 })
      return defaultResponse(path)
    }
    if (path === 'info') return okInfo()
    if (gated && gate) await gate
    return path === 'model' ? okModel() : okQuota()
  })
  try {
    await withCli({ auth: enterpriseAuth(), cliState: null }, async () => {
      const host = mockHost({
        settings: { billingResetDay: 25 },
        storage: { locale: 'en-US' },
        results: {
          'notifications.show': () => {
            throw hostError('not_permitted', 'notifications are off')
          }
        }
      })
      const worker = await mountWorker(main, { host })
      assert.equal((await worker.request('usage.get')).status, 'ready')
      gated = true
      gate = new Promise<void>((resolve) => {
        release = resolve
      })
      const before = calls
      const first = worker.request('usage.refresh')
      const second = worker.request('usage.refresh')
      await waitFor(() => calls > before)
      assert.equal(calls - before, 2)
      release!()
      const [a, b] = await Promise.all([first, second])
      assert.equal(a.status, 'ready')
      assert.equal(b.status, 'ready')
      gated = false
      mode = 'auth'
      const denied = await worker.request('usage.refresh')
      assert.equal(denied.status, 'needs-auth')
      assert.equal(worker.refusals.some((refusal) => refusal.method === 'notifications.show'), false)
    })
  } finally {
    restoreFetch()
  }
})

test('authorizes through browser login, tracks codes and refreshes', async () => {
  const restoreFetch = installFetch((url) => defaultResponse(route(url)))
  try {
    await withCli(
      { auth: patAuth(), cliState: { stdout: 'If the screen shows a code, paste it below\n', stayMs: 60000 } },
      async ({ home }) => {
        const host = mockHost({ settings: { billingResetDay: 25 }, storage: { locale: 'en-US' } })
        const worker = await mountWorker(main, { host })
        assert.equal((await worker.request('usage.get')).status, 'needs-auth')
        const waiting = await worker.request('usage.authorize')
        assert.equal(waiting.status, 'waiting-auth')
        const second = await worker.request('usage.get')
        assert.equal(second.status, 'waiting-auth')
        await waitFor(() => lastStatus(host)?.text === 'Trae Usage: Waiting…')
        assert.equal(lastStatus(host)?.tone, 'warning')
        assert.match(lastStatus(host)?.tooltip ?? '', /If a code appears/)
        const again = await worker.request('usage.authorize')
        assert.equal(again.status, 'waiting-auth')
        await sleep(1000)
        const detected = await worker.request('usage.get')
        assert.equal(detected.needsCode, true)
        await assert.rejects(() => worker.request('usage.submitCode', { code: '   ' }), /Code is required/)
        await assert.rejects(
          () => worker.request('usage.submitCode', { code: 7 as unknown as string }),
          /Code is required/
        )
        const submitted = await worker.request('usage.submitCode', { code: 'abc123' })
        assert.equal(submitted.needsCode, false)
        writeFileSync(join(home, 'auth.json'), enterpriseAuth())
        await waitForValue(() => worker.request('usage.get'), (snapshot) => snapshot.status === 'ready', 4000)
        const ready = await worker.request('usage.get')
        assert.equal(ready.money, 11.8)
        assert.equal(worker.logs.some((line) => line.includes('enterprise login started')), true)
        assert.equal(JSON.stringify(host.data()).includes('token-value'), false)
      }
    )
  } finally {
    restoreFetch()
  }
})

test('authorize reports a missing CLI and handles a CLI that exits without login', async () => {
  const empty = mkdtempSync(join(tmpdir(), 'trae-usage-no-cli-'))
  try {
    await withEnvAsync(
      {
        TRAECLI_HOME: empty,
        TRAECLI_PATH: undefined,
        PATH: empty,
        HOME: empty,
        USERPROFILE: empty,
        APPDATA: undefined
      },
      async () => {
        const host = mockHost({ settings: { billingResetDay: 25 }, storage: { locale: 'en-US' } })
        const worker = await mountWorker(main, { host })
        assert.equal((await worker.request('usage.get')).status, 'missing-cli')
        const result = await worker.request('usage.authorize')
        assert.equal(result.status, 'missing-cli')
        assert.equal(result.reason, 'Trae CLI is not installed.')
        assert.equal(await worker.command('traeUsage.authorize'), 'missing-cli')
      }
    )
  } finally {
    await main.deactivate()
    rmSync(empty, { recursive: true, force: true })
  }

  await withCli({ cliState: { stayMs: 5 } }, async () => {
    const host = mockHost({ settings: { billingResetDay: 25 }, storage: { locale: 'en-US' } })
    const worker = await mountWorker(main, { host })
    assert.equal((await worker.request('usage.authorize')).status, 'waiting-auth')
    const realNow = Date.now
    Date.now = () => realNow() + 10_000
    try {
      const result = await waitForValue(
        () => worker.request('usage.get'),
        (snapshot) => snapshot.status === 'needs-auth' && String(snapshot.reason).includes('not signed in'),
        3000
      )
      assert.equal(result.reason, 'Trae CLI is not signed in.')
    } finally {
      Date.now = realNow
    }
  })
})

test('authorize surfaces spawn failures with a fallback message', async () => {
  await withCli({ auth: patAuth(), cliState: null }, async () => {
    const host = mockHost({ settings: { billingResetDay: 25 }, storage: { locale: 'en-US' } })
    const worker = await mountWorker(main, { host })
    assert.equal((await worker.request('usage.get')).status, 'needs-auth')
    const originalSpawn = cp.spawn
    try {
      ;(cp as unknown as { spawn: unknown }).spawn = () => {
        throw new Error('spawn failed')
      }
      syncBuiltinESMExports()
      const failed = await worker.request('usage.authorize')
      assert.equal(failed.status, 'needs-auth')
      assert.equal(failed.reason, 'spawn failed')
      ;(cp as unknown as { spawn: unknown }).spawn = () => {
        throw 'raw failure'
      }
      syncBuiltinESMExports()
      const raw = await worker.request('usage.authorize')
      assert.equal(raw.status, 'needs-auth')
      assert.equal(raw.reason, 'Enterprise login failed.')
    } finally {
      ;(cp as unknown as { spawn: unknown }).spawn = originalSpawn
      syncBuiltinESMExports()
    }
  })
})

test('keeps waiting for browser login and its code input when a poll refresh runs', async () => {
  await withCli(
    { auth: patAuth(), cliState: { stdout: 'If the screen shows a code, paste it below\n', stayMs: 60000 } },
    async () => {
      const host = mockHost({ settings: { billingResetDay: 25 }, storage: { locale: 'en-US' } })
      const worker = await mountWorker(main, { host })
      assert.equal((await worker.request('usage.authorize')).status, 'waiting-auth')
      await waitForValue(() => worker.request('usage.get'), (snapshot) => snapshot.needsCode)
      const refreshed = await worker.request('usage.refresh')
      assert.equal(refreshed.status, 'waiting-auth')
      assert.equal(refreshed.needsCode, true)
      assert.equal(lastStatus(host)?.text, 'Trae Usage: Waiting…')
    }
  )
})

test('keeps working when the status bar update fails', async () => {
  await withCli({ auth: patAuth(), cliState: null }, async () => {
    const host = mockHost({
      settings: { billingResetDay: 25 },
      storage: { locale: 'en-US' },
      results: {
        'statusBar.update': () => {
          throw hostError('not_permitted', 'status bar is off')
        }
      }
    })
    const worker = await mountWorker(main, { host })
    assert.equal((await worker.request('usage.refresh')).status, 'needs-auth')
    assert.ok(worker.logs.includes('status bar update failed'))
  })
})

test('times out browser login and reports the error state', async () => {
  await withCli({ auth: patAuth(), cliState: { stayMs: 60000 } }, async () => {
    const host = mockHost({ settings: { billingResetDay: 25 }, storage: { locale: 'en-US' } })
    const worker = await mountWorker(main, { host })
    assert.equal((await worker.request('usage.authorize')).status, 'waiting-auth')
    const realNow = Date.now
    Date.now = () => realNow() + 10 * 60 * 1000
    try {
      const result = await waitForValue(
        () => worker.request('usage.get'),
        (snapshot) => snapshot.status === 'needs-auth' && String(snapshot.reason).includes('timed out'),
        3000
      )
      assert.equal(result.reason, 'Enterprise login timed out.')
      assert.equal(result.needsCode, false)
    } finally {
      Date.now = realNow
    }
  })
})

test('routes status bar commands for ready, waiting, encrypted and missing CLI states', async () => {
  const restoreFetch = installFetch((url) => defaultResponse(route(url)))
  try {
    await withCli({ auth: enterpriseAuth(), cliState: null }, async () => {
      const host = mockHost({ settings: { billingResetDay: 25 }, storage: { locale: 'en-US' } })
      const worker = await mountWorker(main, { host })
      const syncBefore = host.callsOf('workspace.list').length
      assert.equal(await worker.command('traeUsage.statusBar'), 'ready')
      assert.ok(host.callsOf('workspace.list').length > syncBefore)
      const refreshBefore = host.callsOf('workspace.list').length
      assert.equal(await worker.command('traeUsage.refresh'), 'ready')
      assert.ok(host.callsOf('workspace.list').length > refreshBefore)
    })

    await withCli({ auth: patAuth(), cliState: { stayMs: 60000 } }, async () => {
      const host = mockHost({ settings: { billingResetDay: 25 }, storage: { locale: 'en-US' } })
      const worker = await mountWorker(main, { host })
      assert.equal(await worker.command('traeUsage.statusBar'), 'waiting-auth')
      await waitFor(() => lastStatus(host)?.text === 'Trae Usage: Waiting…')
      assert.equal(await worker.command('traeUsage.statusBar'), 'waiting-auth')
    })

    await withCli({ age: true, cliState: { stayMs: 60000 } }, async () => {
      const host = mockHost({ settings: { billingResetDay: 25 }, storage: { locale: 'en-US' } })
      const worker = await mountWorker(main, { host })
      assert.equal((await worker.request('usage.get')).status, 'encrypted')
      assert.equal(await worker.command('traeUsage.statusBar'), 'waiting-auth')
    })
  } finally {
    restoreFetch()
  }

  const empty = mkdtempSync(join(tmpdir(), 'trae-usage-no-cli-'))
  try {
    await withEnvAsync(
      {
        TRAECLI_HOME: empty,
        TRAECLI_PATH: undefined,
        PATH: empty,
        HOME: empty,
        USERPROFILE: empty,
        APPDATA: undefined
      },
      async () => {
        const host = mockHost({ settings: { billingResetDay: 25 }, storage: { locale: 'en-US' } })
        const worker = await mountWorker(main, { host })
        assert.equal(await worker.command('traeUsage.statusBar'), 'missing-cli')
      }
    )
  } finally {
    await main.deactivate()
    rmSync(empty, { recursive: true, force: true })
  }
})

test('shows loading in the status bar during a status bar click refresh', async () => {
  let gate: Promise<void> | null = null
  let release: (() => void) | null = null
  let gated = false
  const restoreFetch = installFetch(async (url) => {
    const path = route(url)
    if (path === 'info') return okInfo()
    if (gated && gate) await gate
    return path === 'model' ? okModel() : okQuota()
  })
  try {
    await withCli({ auth: enterpriseAuth(), cliState: null }, async () => {
      const host = mockHost({ settings: { billingResetDay: 25 }, storage: { locale: 'zh-CN' } })
      const worker = await mountWorker(main, { host })
      assert.equal((await worker.request('usage.get')).status, 'ready')
      assert.match(lastStatus(host)?.text ?? '', /^Trae 用量：10\.00%/)

      gated = true
      gate = new Promise<void>((resolve) => {
        release = resolve
      })
      const pending = worker.command('traeUsage.statusBar')
      await waitFor(() => lastStatus(host)?.text === 'Trae 用量：刷新中…')
      assert.equal(lastStatus(host)?.icon, 'refresh')
      assert.equal(lastStatus(host)?.tone, 'neutral')

      release!()
      assert.equal(await pending, 'ready')
      assert.match(lastStatus(host)?.text ?? '', /^Trae 用量：10\.00%/)
      assert.equal(lastStatus(host)?.icon, 'zap')
    })
  } finally {
    restoreFetch()
  }
})

test('wires settings, storage and polling listeners through a stub host', async () => {
  const realSetTimeout = globalThis.setTimeout
  const pending: Array<() => void> = []
  globalThis.setTimeout = ((handler: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
    if ((ms ?? 0) >= 1000) {
      pending.push(() => handler(...args))
      return 123 as unknown as ReturnType<typeof setTimeout>
    }
    return realSetTimeout(handler as () => void, ms, ...args)
  }) as typeof setTimeout
  let statusCalls = 0
  let posts = 0
  const settingsListeners: Array<(change: { key: string }) => void> = []
  let storageListener: ((change: { key: string }) => void) | undefined
  const eventHandlers = new Map<string, (payload: unknown) => void>()
  const orca = {
    api: { major: 1, minor: 10 },
    storage: {
      get: async (key: string) => (key === 'snapshot' ? null : 'en-US'),
      set: async () => {},
      onDidChange: (listener: (change: { key: string }) => void) => {
        storageListener = listener
        return { dispose() {} }
      }
    },
    settings: {
      get: async (key?: string) => (key ? 25 : { billingResetDay: 25 }),
      onDidChange: (listener: (change: { key: string }) => void) => {
        settingsListeners.push(listener)
        return { dispose() {} }
      }
    },
    events: {
      on: (event: string, handler: (payload: unknown) => void) => {
        eventHandlers.set(event, handler)
        return { dispose() {} }
      }
    },
    panels: {
      handle: () => {},
      post: () => {
        posts += 1
      }
    },
    commands: { register: () => {} },
    host: {
      call: async (method: string) => {
        if (method === 'statusBar.update') statusCalls += 1
        return {}
      }
    },
    log: () => {}
  } as unknown as OrcaWorkerApi
  await withCli({ auth: patAuth(), cliState: null }, async () => {
    try {
      await main.default(orca)
      assert.ok(pending.length >= 1)
      const firstPending = pending.splice(0)
      await main.default(orca)
      assert.ok(pending.length >= 1)
      const before = statusCalls
      for (const handler of [...firstPending, ...pending.splice(0)]) handler()
      await waitFor(() => statusCalls > before)
      const stable = statusCalls
      storageListener!({ key: 'other' })
      await sleep(50)
      assert.equal(statusCalls, stable)
      storageListener!({ key: 'locale' })
      await waitFor(() => statusCalls > stable)
      const afterLocale = statusCalls
      for (const listener of settingsListeners) listener({ key: 'billingResetDay' })
      await waitFor(() => statusCalls > afterLocale)
      assert.ok(posts > 0)
      assert.ok(eventHandlers.has('agent.status.changed'))
      assert.ok(eventHandlers.has('workspace.changed'))
    } finally {
      globalThis.setTimeout = realSetTimeout
      await main.deactivate()
      await main.deactivate()
    }
  })
})
