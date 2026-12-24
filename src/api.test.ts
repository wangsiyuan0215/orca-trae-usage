import { assert, test } from 'orca/testing'
import { fetchUsage, resetEnterpriseCache, UsageError } from './api'

const MODEL = 'get_user_model_usage'
const QUOTA = 'get_personal_quota'
const INFO = 'GetUserInfo'

type Routes = Record<'model' | 'quota' | 'info', () => Response | Promise<Response>>

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

function okModel() {
  return json({
    code: 0,
    user_usage_list: [
      {
        in_seat_detail: {
          chat_usage_details: [{ config_name: 'glm', display_name: 'GLM', total_cost_currency: 3.5 }]
        }
      }
    ]
  })
}

function okQuota() {
  return json({ code: 0, user_model_quota: { seat_pool_currency_quota: 118 } })
}

function okInfo() {
  return json({ code: 0, Data: { TenantInfoBase: { TenantName: 'Example Co' } } })
}

function route(url: string): keyof Routes {
  if (url.endsWith(MODEL)) return 'model'
  if (url.endsWith(QUOTA)) return 'quota'
  if (url.endsWith(INFO)) return 'info'
  throw new Error(`unexpected url ${url}`)
}

async function withRoutes(routes: Partial<Routes>, fn: () => Promise<void>): Promise<void> {
  resetEnterpriseCache()
  const original = globalThis.fetch
  globalThis.fetch = (async (input) => {
    const path = route(String(input))
    const handler = routes[path]
    if (!handler) return json({ code: 0 })
    return handler()
  }) as typeof fetch
  try {
    await fn()
  } finally {
    globalThis.fetch = original
  }
}

test('maps a 30017 usage response to a needs-auth error', async () => {
  await withRoutes(
    {
      model: () => json({ code: 30017, message: '当前账号无权访问此功能' }),
      quota: okQuota,
      info: okInfo
    },
    async () => {
      await assert.rejects(() => fetchUsage('token', '1'), (error: unknown) => {
        assert.ok(error instanceof UsageError)
        assert.equal(error.needsAuth, true)
        assert.equal(error.retryable, false)
        return true
      })
    }
  )
})

test('reads quota, enterprise name and model spend from console responses', async () => {
  await withRoutes({ model: okModel, quota: okQuota, info: okInfo }, async () => {
    const data = await fetchUsage('token', '1')
    assert.equal(data.quotaLimit, 118)
    assert.equal(data.enterpriseName, 'Example Co')
    assert.equal(data.summary.money, 3.5)
    assert.equal(data.summary.entries[0]?.name, 'GLM')
  })
})

test('wraps fetch failures as retryable errors', async () => {
  await withRoutes(
    {
      model: () => {
        throw new Error('socket closed')
      },
      quota: okQuota,
      info: okInfo
    },
    async () => {
      await assert.rejects(() => fetchUsage('token', '1'), (error: unknown) => {
        assert.ok(error instanceof UsageError)
        assert.equal(error.message, 'socket closed')
        assert.equal(error.retryable, true)
        return true
      })
    }
  )

  resetEnterpriseCache()
  const original = globalThis.fetch
  globalThis.fetch = (async () => {
    throw 'not-an-error'
  }) as typeof fetch
  try {
    await assert.rejects(() => fetchUsage('token', '1'), /Usage request failed\./)
  } finally {
    globalThis.fetch = original
  }
})

test('keeps a non-JSON response as raw text before failing on a missing code', async () => {
  await withRoutes(
    {
      model: () => new Response('gateway noise', { status: 200 }),
      quota: okQuota,
      info: okInfo
    },
    async () => {
      await assert.rejects(() => fetchUsage('token', '1'), /failed with code undefined: /)
    }
  )
})

test('maps HTTP statuses to auth, retryable and plain failures', async () => {
  const cases: Array<[number, 'model' | 'quota', 'needsAuth' | 'retryable' | 'plain', RegExp]> = [
    [401, 'model', 'needsAuth', /Model usage request rejected the CLI login \(HTTP 401\)\./],
    [403, 'quota', 'needsAuth', /Personal quota request rejected the CLI login \(HTTP 403\)\./],
    [429, 'model', 'retryable', /Model usage request returned HTTP 429\./],
    [503, 'quota', 'retryable', /Personal quota request returned HTTP 503\./],
    [404, 'model', 'plain', /Model usage request returned HTTP 404\./],
    [418, 'quota', 'plain', /Personal quota request returned HTTP 418\./]
  ]
  for (const [status, target, kind, message] of cases) {
    await withRoutes(
      {
        model: target === 'model' ? () => json({}, status) : okModel,
        quota: target === 'quota' ? () => json({}, status) : okQuota,
        info: okInfo
      },
      async () => {
        await assert.rejects(() => fetchUsage('token', '1'), (error: unknown) => {
          assert.ok(error instanceof UsageError)
          assert.match(error.message, message)
          assert.equal(error.needsAuth, kind === 'needsAuth')
          assert.equal(error.retryable, kind === 'retryable')
          return true
        })
      }
    )
  }
})

test('maps console error codes with and without messages', async () => {
  await withRoutes(
    {
      model: () => json({ code: 30011 }),
      quota: okQuota,
      info: okInfo
    },
    async () => {
      await assert.rejects(() => fetchUsage('token', '1'), (error: unknown) => {
        assert.ok(error instanceof UsageError)
        assert.equal(error.needsAuth, true)
        return true
      })
    }
  )

  await withRoutes(
    {
      model: okModel,
      quota: () => json({ code: 30017 }),
      info: okInfo
    },
    async () => {
      await assert.rejects(() => fetchUsage('token', '1'), (error: unknown) => {
        assert.ok(error instanceof UsageError)
        assert.equal(error.needsAuth, true)
        return true
      })
    }
  )

  await withRoutes(
    {
      model: () => json({ code: 123, message: 'boom' }),
      quota: okQuota,
      info: okInfo
    },
    async () => {
      await assert.rejects(() => fetchUsage('token', '1'), /Model usage request failed with code 123: boom/)
    }
  )

  await withRoutes(
    {
      model: okModel,
      quota: () => json({ code: 456 }),
      info: okInfo
    },
    async () => {
      await assert.rejects(() => fetchUsage('token', '1'), /Personal quota request failed with code 456: $/)
    }
  )
})

test('rejects malformed model usage and quota responses', async () => {
  await withRoutes(
    {
      model: () => json({ code: 0, user_usage_list: 'none' }),
      quota: okQuota,
      info: okInfo
    },
    async () => {
      await assert.rejects(
        () => fetchUsage('token', '1'),
        /Model usage response did not contain a user usage list\./
      )
    }
  )

  await withRoutes(
    {
      model: okModel,
      quota: () => json({ code: 0 }),
      info: okInfo
    },
    async () => {
      await assert.rejects(
        () => fetchUsage('token', '1'),
        /Personal quota response did not contain a valid seat currency quota\./
      )
    }
  )

  await withRoutes(
    {
      model: okModel,
      quota: () => json({ code: 0, user_model_quota: { seat_pool_currency_quota: 0 } }),
      info: okInfo
    },
    async () => {
      await assert.rejects(
        () => fetchUsage('token', '1'),
        /Personal quota response did not contain a valid seat currency quota\./
      )
    }
  )
})

test('caches the enterprise name per user and tolerates user info failures', async () => {
  let infoCalls = 0
  await withRoutes(
    {
      model: okModel,
      quota: okQuota,
      info: () => {
        infoCalls += 1
        return json({ code: 0, Data: { TenantInfoBase: { TenantName: ' Example Co ' } } })
      }
    },
    async () => {
      assert.equal((await fetchUsage('token', '1')).enterpriseName, 'Example Co')
      assert.equal((await fetchUsage('token', '1')).enterpriseName, 'Example Co')
      assert.equal(infoCalls, 1)
    }
  )

  await withRoutes(
    {
      model: okModel,
      quota: okQuota,
      info: () => json({ code: 0, Data: {} })
    },
    async () => {
      assert.equal((await fetchUsage('token', '2')).enterpriseName, null)
    }
  )

  await withRoutes(
    {
      model: okModel,
      quota: okQuota,
      info: () => json({ code: 0, Data: { TenantInfoBase: { TenantName: 7 } } })
    },
    async () => {
      assert.equal((await fetchUsage('token', '3')).enterpriseName, null)
    }
  )

  resetEnterpriseCache()
  const original = globalThis.fetch
  globalThis.fetch = (async (input) => {
    const path = route(String(input))
    if (path === 'info') throw new Error('info down')
    return path === 'model' ? okModel() : okQuota()
  }) as typeof fetch
  try {
    assert.equal((await fetchUsage('token', '4')).enterpriseName, null)
  } finally {
    globalThis.fetch = original
  }
})

test('drops the old enterprise cache when a different user fails to load user info', async () => {
  const original = globalThis.fetch
  globalThis.fetch = (async (input) => {
    const path = route(String(input))
    if (path === 'model') return okModel()
    if (path === 'quota') return okQuota()
    return json({ code: 0, Data: { TenantInfoBase: { TenantName: 'First Co' } } })
  }) as typeof fetch
  try {
    resetEnterpriseCache()
    assert.equal((await fetchUsage('token', '1')).enterpriseName, 'First Co')
    globalThis.fetch = (async (input) => {
      const path = route(String(input))
      if (path === 'info') return json({ code: 500 }, 200)
      return path === 'model' ? okModel() : okQuota()
    }) as typeof fetch
    assert.equal((await fetchUsage('token', '2')).enterpriseName, null)
    assert.equal((await fetchUsage('token', '1')).enterpriseName, 'First Co')
  } finally {
    globalThis.fetch = original
    resetEnterpriseCache()
  }
})
