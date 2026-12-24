import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import * as main from './worker'

function writeAuth(home: string, loginMethod: string): void {
  mkdirSync(home, { recursive: true })
  const bin = join(home, process.platform === 'win32' ? 'traecli.exe' : 'traecli')
  writeFileSync(bin, '')
  if (process.platform !== 'win32') chmodSync(bin, 0o755)
  process.env.TRAECLI_PATH = bin
  writeFileSync(
    join(home, 'auth.json'),
    JSON.stringify({
      trae: {
        access_token: 'token-value-not-a-real-secret',
        user_id: '42',
        login_method: loginMethod,
        expires_at: '2099-01-01T00:00:00.000Z'
      }
    })
  )
}

test('asks for enterprise login when CLI is on PAT', async () => {
  const home = mkdtempSync(join(tmpdir(), 'trae-usage-worker-'))
  const previousHome = process.env.TRAECLI_HOME
  const previousBin = process.env.TRAECLI_PATH
  process.env.TRAECLI_HOME = home
  writeAuth(home, 'trae_pat')
  const host = mockHost({ settings: { billingResetDay: 25 }, storage: { locale: 'en-US' } })
  try {
    const worker = await mountWorker(main, { host })
    try {
      const snapshot = await worker.request('usage.get')
      assert.equal(snapshot.status, 'needs-auth')
      assert.match(String(snapshot.reason), /personal access token/)
      assert.equal(JSON.stringify(snapshot).includes('token-value'), false)
      const status = host.callsOf('statusBar.update').at(-1) as { text: string }
      assert.equal(status.text, 'Trae Usage: Authorize')
      assert.deepEqual(worker.refusals, [])
    } finally {
      await worker.deactivate()
    }
  } finally {
    if (previousHome == null) delete process.env.TRAECLI_HOME
    else process.env.TRAECLI_HOME = previousHome
    if (previousBin == null) delete process.env.TRAECLI_PATH
    else process.env.TRAECLI_PATH = previousBin
    rmSync(home, { recursive: true, force: true })
  }
})

test('loads quota and model spend from an enterprise CLI login', async () => {
  const home = mkdtempSync(join(tmpdir(), 'trae-usage-worker-'))
  const previousHome = process.env.TRAECLI_HOME
  const previousBin = process.env.TRAECLI_PATH
  const originalFetch = globalThis.fetch
  process.env.TRAECLI_HOME = home
  writeAuth(home, 'trae_tob_browser')
  globalThis.fetch = (async (input) => {
    const url = String(input)
    if (url.endsWith('get_user_model_usage')) {
      return new Response(
        JSON.stringify({
          code: 0,
          user_usage_list: [
            {
              in_seat_detail: {
                chat_usage_details: [{ config_name: 'glm', display_name: 'GLM', total_cost_currency: 11.8 }]
              }
            }
          ]
        }),
        { status: 200 }
      )
    }
    if (url.endsWith('get_personal_quota')) {
      return new Response(JSON.stringify({ code: 0, user_model_quota: { seat_pool_currency_quota: 118 } }), {
        status: 200
      })
    }
    return new Response(JSON.stringify({ code: 0, Data: { TenantInfoBase: { TenantName: 'Example Co' } } }), {
      status: 200
    })
  }) as typeof fetch

  const host = mockHost({ settings: { billingResetDay: 25 }, storage: { locale: 'zh-CN' } })
  try {
    const worker = await mountWorker(main, { host })
    try {
      const snapshot = await worker.request('usage.get')
      assert.equal(snapshot.status, 'ready')
      assert.equal(snapshot.quotaLimit, 118)
      assert.equal(snapshot.money, 11.8)
      assert.equal(snapshot.enterpriseName, 'Example Co')
      assert.equal(snapshot.entries[0]?.name, 'GLM')
      const stored = host.data().storage.snapshot as { money: number }
      assert.equal(stored.money, 11.8)
      const status = host.callsOf('statusBar.update').at(-1) as { text: string; tooltip: string }
      assert.match(status.text, /^Trae 用量：10\.00%（剩余 90\.00%）$/)
      assert.equal(status.tooltip, 'Example Co · ¥11.800 / ¥118')
      assert.equal(status.tooltip.includes('GLM'), false)
      assert.equal(JSON.stringify(host.data()).includes('token-value'), false)
    } finally {
      await worker.deactivate()
    }
  } finally {
    globalThis.fetch = originalFetch
    if (previousHome == null) delete process.env.TRAECLI_HOME
    else process.env.TRAECLI_HOME = previousHome
    if (previousBin == null) delete process.env.TRAECLI_PATH
    else process.env.TRAECLI_PATH = previousBin
    rmSync(home, { recursive: true, force: true })
  }
})
