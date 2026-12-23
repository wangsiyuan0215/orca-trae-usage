import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, test } from 'orca/testing'
import { loginBrowserOpenFailed, readAuth } from './auth'

function withCliHome(files: Record<string, string>, fn: () => void): void {
  const home = mkdtempSync(join(tmpdir(), 'trae-usage-auth-'))
  const previous = process.env.TRAECLI_HOME
  process.env.TRAECLI_HOME = home
  mkdirSync(home, { recursive: true })
  for (const [name, body] of Object.entries(files)) writeFileSync(join(home, name), body)
  try {
    fn()
  } finally {
    if (previous == null) delete process.env.TRAECLI_HOME
    else process.env.TRAECLI_HOME = previous
  }
}

test('treats PAT login as unusable for usage queries', () => {
  withCliHome(
    {
      'auth.json': JSON.stringify({
        trae: {
          access_token: 'token-value-not-a-real-secret',
          user_id: '1',
          login_method: 'trae_pat',
          expires_at: '2099-01-01T00:00:00.000Z'
        }
      })
    },
    () => {
      assert.equal(readAuth().kind, 'pat')
    }
  )
})

test('accepts enterprise browser login and rejects an expired token', () => {
  withCliHome(
    {
      'auth.json': JSON.stringify({
        trae: {
          access_token: 'token-value-not-a-real-secret',
          user_id: '42',
          login_method: 'trae_tob_browser',
          expires_at: '2099-01-01T00:00:00.000Z'
        }
      })
    },
    () => {
      const auth = readAuth()
      assert.equal(auth.kind, 'ready')
      if (auth.kind === 'ready') assert.equal(auth.userId, '42')
    }
  )

  withCliHome(
    {
      'auth.json': JSON.stringify({
        trae: {
          access_token: 'token-value-not-a-real-secret',
          user_id: '42',
          login_method: 'trae_tob_browser',
          expires_at: '2020-01-01T00:00:00.000Z'
        }
      })
    },
    () => {
      assert.equal(readAuth().kind, 'expired')
    }
  )
})

test('opens a browser from the plugin only when CLI could not', () => {
  assert.equal(loginBrowserOpenFailed('Opened Trae enterprise login for console.enterprise.trae.cn'), false)
  assert.equal(
    loginBrowserOpenFailed('Could not open a browser. Open this link on a device with a browser:'),
    true
  )
})

test('reports encrypted storage when auth.json is missing', () => {
  withCliHome({ 'traecli_auth.age': 'encrypted' }, () => {
    assert.equal(readAuth().kind, 'encrypted')
  })
})
