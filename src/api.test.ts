import { assert, test } from 'orca/testing'
import { fetchUsage, resetEnterpriseCache, UsageError } from './api'

test('maps a 30017 usage response to a needs-auth error', async () => {
  resetEnterpriseCache()
  const original = globalThis.fetch
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ code: 30017, message: '当前账号无权访问此功能' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' }
    })) as typeof fetch
  try {
    await assert.rejects(() => fetchUsage('token', '1'), (error: unknown) => {
      assert.ok(error instanceof UsageError)
      assert.equal(error.needsAuth, true)
      return true
    })
  } finally {
    globalThis.fetch = original
  }
})

test('reads quota, enterprise name and model spend from console responses', async () => {
  resetEnterpriseCache()
  const original = globalThis.fetch
  globalThis.fetch = (async (input) => {
    const url = String(input)
    if (url.endsWith('get_user_model_usage')) {
      return new Response(
        JSON.stringify({
          code: 0,
          user_usage_list: [
            {
              in_seat_detail: {
                chat_usage_details: [{ config_name: 'glm', display_name: 'GLM', total_cost_currency: 3.5 }]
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
  try {
    const data = await fetchUsage('token', '1')
    assert.equal(data.quotaLimit, 118)
    assert.equal(data.enterpriseName, 'Example Co')
    assert.equal(data.summary.money, 3.5)
    assert.equal(data.summary.entries[0]?.name, 'GLM')
  } finally {
    globalThis.fetch = original
  }
})
