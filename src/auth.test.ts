import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, test } from 'orca/testing'
import { findTraecli, loginBrowserOpenFailed, readAuth } from './auth'

function writeFakeCli(dir: string): string {
  const bin = join(dir, process.platform === 'win32' ? 'traecli.exe' : 'traecli')
  writeFileSync(bin, '')
  if (process.platform !== 'win32') chmodSync(bin, 0o755)
  return bin
}

function withCliHome(files: Record<string, string>, fn: (home: string) => void): void {
  const home = mkdtempSync(join(tmpdir(), 'trae-usage-auth-'))
  const bin = writeFakeCli(home)
  const previousHome = process.env.TRAECLI_HOME
  const previousBin = process.env.TRAECLI_PATH
  process.env.TRAECLI_HOME = home
  process.env.TRAECLI_PATH = bin
  mkdirSync(home, { recursive: true })
  for (const [name, body] of Object.entries(files)) writeFileSync(join(home, name), body)
  try {
    fn(home)
  } finally {
    if (previousHome == null) delete process.env.TRAECLI_HOME
    else process.env.TRAECLI_HOME = previousHome
    if (previousBin == null) delete process.env.TRAECLI_PATH
    else process.env.TRAECLI_PATH = previousBin
    rmSync(home, { recursive: true, force: true })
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

test('finds traecli on PATH with per-OS executable names', () => {
  const dir = mkdtempSync(join(tmpdir(), 'trae-usage-path-'))
  const expected = join(dir, process.platform === 'win32' ? 'traecli.cmd' : 'traecli')
  writeFileSync(expected, '')
  const savedPath = process.env.PATH
  const savedOverride = process.env.TRAECLI_PATH
  try {
    delete process.env.TRAECLI_PATH
    process.env.PATH = dir
    assert.equal(findTraecli(), expected)
  } finally {
    if (savedPath == null) delete process.env.PATH
    else process.env.PATH = savedPath
    if (savedOverride == null) delete process.env.TRAECLI_PATH
    else process.env.TRAECLI_PATH = savedOverride
    rmSync(dir, { recursive: true, force: true })
  }
})

test('uses TRAECLI_PATH override and reports missing-cli when no CLI exists', () => {
  withCliHome({}, (home) => {
    assert.equal(findTraecli(), process.env.TRAECLI_PATH)
    assert.equal(readAuth().kind, 'logged-out')

    const keys = ['TRAECLI_PATH', 'PATH', 'HOME', 'USERPROFILE', 'APPDATA'] as const
    const saved = Object.fromEntries(keys.map((key) => [key, process.env[key]]))
    try {
      process.env.TRAECLI_PATH = join(home, 'does-not-exist')
      process.env.PATH = join(home, 'empty-bin')
      process.env.HOME = join(home, 'empty-home')
      process.env.USERPROFILE = process.env.HOME
      delete process.env.APPDATA
      assert.equal(findTraecli(), null)
      assert.equal(readAuth().kind, 'missing-cli')
    } finally {
      for (const key of keys) {
        if (saved[key] == null) delete process.env[key]
        else process.env[key] = saved[key]
      }
    }
  })
})
