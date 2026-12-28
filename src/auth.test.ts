import cp from 'node:child_process'
import { EventEmitter } from 'node:events'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, test } from 'orca/testing'
import {
  authPath,
  browserCommand,
  cliHome,
  findTraecli,
  loginBrowserOpenFailed,
  loginNeedsCode,
  loginRunning,
  readAuth,
  startEnterpriseLogin,
  stopLogin,
  submitLoginCode,
  waitForEnterpriseLogin
} from './auth'

const realPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!
const ENV_KEYS = ['TRAECLI_HOME', 'TRAECLI_PATH', 'TRAE_HOME', 'FAKE_TRAECLI_STATE', 'PATH', 'HOME', 'USERPROFILE', 'APPDATA'] as const
const RUNNER = `const fs = require('fs')
const cfg = JSON.parse(fs.readFileSync(process.env.FAKE_TRAECLI_STATE, 'utf8'))
if (cfg.argsFile) fs.appendFileSync(cfg.argsFile, JSON.stringify(process.argv.slice(2)) + '\\n')
if (cfg.stderr) process.stderr.write(cfg.stderr)
if (cfg.stdout) process.stdout.write(cfg.stdout)
if (cfg.chunks) {
  for (const chunk of cfg.chunks) {
    setTimeout(() => (chunk.stderr ? process.stderr : process.stdout).write(chunk.text), chunk.after)
  }
}
if (cfg.writeCodeFile) {
  process.stdin.setEncoding('utf8')
  process.stdin.on('data', (chunk) => fs.appendFileSync(cfg.writeCodeFile, chunk))
  process.stdin.resume()
}
if (cfg.exitNow) process.exit(cfg.exitCode ?? 0)
if (cfg.stayMs != null) setTimeout(() => process.exit(cfg.exitCode ?? 0), cfg.stayMs)
`

function tempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix))
}

function setPlatform(value: string): void {
  Object.defineProperty(process, 'platform', { ...realPlatform, value })
}

async function withEnv(values: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>>, fn: () => void | Promise<void>): Promise<void> {
  const saved = new Map<string, string | undefined>()
  for (const key of ENV_KEYS) saved.set(key, process.env[key])
  for (const [key, value] of Object.entries(values)) {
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

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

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

function posixCmdBin(dir: string, name: string, js: string): string {
  const script = join(dir, `${name}-main.js`)
  writeFileSync(script, js)
  const path = join(dir, `${name}.cmd`)
  writeFileSync(path, `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`)
  chmodSync(path, 0o755)
  return path
}

function writeFakeCli(dir: string): string {
  const bin = join(dir, realPlatform.value === 'win32' ? 'traecli.exe' : 'traecli')
  writeFileSync(bin, '')
  if (realPlatform.value !== 'win32') chmodSync(bin, 0o755)
  return bin
}

async function withCliHome(files: Record<string, string>, fn: (home: string) => void | Promise<void>): Promise<void> {
  const home = tempDir('trae-usage-auth-')
  const bin = writeFakeCli(home)
  await withEnv({ TRAECLI_HOME: home, TRAECLI_PATH: bin }, async () => {
    for (const [name, body] of Object.entries(files)) writeFileSync(join(home, name), body)
    try {
      await fn(home)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })
}

function authFile(trae: Record<string, unknown>): string {
  return JSON.stringify({ trae })
}

async function withFakeLogin(config: Record<string, unknown>, fn: (ctx: {
  home: string
  bin: string
  state: string
  setConfig: (next: Record<string, unknown>) => void
}) => void | Promise<void>): Promise<void> {
  const dir = tempDir('trae-usage-login-')
  const home = join(dir, 'home')
  mkdirSync(home, { recursive: true })
  const stateFile = join(dir, 'state.json')
  const setConfig = (next: Record<string, unknown>) => writeFileSync(stateFile, JSON.stringify(next))
  setConfig(config)
  const bin = nodeBin(dir, 'traecli', RUNNER)
  await withEnv({ TRAECLI_HOME: home, TRAECLI_PATH: bin, FAKE_TRAECLI_STATE: stateFile }, async () => {
    try {
      await fn({ home, bin, state: stateFile, setConfig })
    } finally {
      stopLogin()
      await sleep(30)
      rmSync(dir, { recursive: true, force: true })
    }
  })
}

function toolBin(dir: string, name: string, outFile: string): string {
  return nodeBin(
    dir,
    name,
    `require('fs').appendFileSync(${JSON.stringify(outFile)}, JSON.stringify([${JSON.stringify(name)}, ...process.argv.slice(2)]) + '\\n')`
  )
}

async function waitFor(check: () => boolean, timeoutMs = 3000): Promise<void> {
  const started = Date.now()
  while (!check() && Date.now() - started < timeoutMs) await sleep(20)
}

test('treats PAT login as unusable for usage queries', async () => {
  await withCliHome(
    {
      'auth.json': authFile({
        access_token: 'token-value-not-a-real-secret',
        user_id: '1',
        login_method: 'trae_pat',
        expires_at: '2099-01-01T00:00:00.000Z'
      })
    },
    () => {
      assert.equal(readAuth().kind, 'pat')
    }
  )
})

test('accepts enterprise browser login and rejects an expired token', async () => {
  await withCliHome(
    {
      'auth.json': authFile({
        access_token: 'token-value-not-a-real-secret',
        user_id: '42',
        login_method: 'trae_tob_browser',
        expires_at: '2099-01-01T00:00:00.000Z'
      })
    },
    () => {
      const auth = readAuth()
      assert.equal(auth.kind, 'ready')
      if (auth.kind === 'ready') {
        assert.equal(auth.userId, '42')
        assert.equal(auth.expiresAt, '2099-01-01T00:00:00.000Z')
      }
    }
  )

  await withCliHome(
    {
      'auth.json': authFile({
        access_token: 'token-value-not-a-real-secret',
        user_id: '42',
        login_method: 'trae_tob_browser',
        expires_at: '2020-01-01T00:00:00.000Z'
      })
    },
    () => {
      const auth = readAuth()
      assert.equal(auth.kind, 'expired')
      if (auth.kind === 'expired') assert.equal(auth.userId, '42')
    }
  )
})

test('handles missing, malformed and unusual auth files', async () => {
  await withCliHome({ 'auth.json': '{not json' }, () => {
    assert.equal(readAuth().kind, 'logged-out')
  })
  await withCliHome({ 'auth.json': '{}' }, () => {
    assert.equal(readAuth().kind, 'logged-out')
  })
  await withCliHome({ 'auth.json': authFile({ login_method: 'trae_tob_browser' }) }, () => {
    assert.equal(readAuth().kind, 'logged-out')
  })
  await withCliHome({ 'auth.json': authFile({ access_token: 'token', login_method: 7 }) }, () => {
    const auth = readAuth()
    assert.equal(auth.kind, 'unsupported')
    if (auth.kind === 'unsupported') assert.equal(auth.loginMethod, null)
  })
  await withCliHome({ 'auth.json': authFile({ access_token: 'token', login_method: 'trae_lt' }) }, () => {
    const auth = readAuth()
    assert.equal(auth.kind, 'unsupported')
    if (auth.kind === 'unsupported') assert.equal(auth.loginMethod, 'trae_lt')
  })
  await withCliHome(
    { 'auth.json': authFile({ access_token: 'token', login_method: 'trae_tob_browser' }) },
    () => {
      const auth = readAuth()
      assert.equal(auth.kind, 'ready')
      if (auth.kind === 'ready') {
        assert.equal(auth.userId, 'unknown')
        assert.equal(auth.expiresAt, null)
      }
    }
  )
  await withCliHome({}, () => {
    assert.equal(readAuth().kind, 'logged-out')
  })
})

test('evaluates string, seconds and millisecond expiries', async () => {
  const base = { access_token: 'token', user_id: '7', login_method: 'trae_tob_browser' }
  await withCliHome(
    { 'auth.json': authFile({ ...base, expires_at: 'not-a-date' }) },
    () => assert.equal(readAuth().kind, 'ready')
  )
  await withCliHome(
    { 'auth.json': authFile({ ...base, expires_at: 1 }) },
    () => {
      const auth = readAuth()
      assert.equal(auth.kind, 'expired')
      if (auth.kind === 'expired') assert.equal(auth.userId, '7')
    }
  )
  await withCliHome(
    { 'auth.json': authFile({ ...base, expires_at: 4102444800 }) },
    () => assert.equal(readAuth().kind, 'ready')
  )
  await withCliHome(
    { 'auth.json': authFile({ ...base, expires_at: 4102444800000 }) },
    () => assert.equal(readAuth().kind, 'ready')
  )
  await withCliHome(
    { 'auth.json': authFile({ ...base, expires_at: { at: 1 } }) },
    () => assert.equal(readAuth().kind, 'ready')
  )
  await withCliHome(
    { 'auth.json': authFile({ access_token: 'token', login_method: 'trae_tob_browser', expires_at: '2020-01-01T00:00:00.000Z' }) },
    () => {
      const auth = readAuth()
      assert.equal(auth.kind, 'expired')
      if (auth.kind === 'expired') assert.equal(auth.userId, null)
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

test('picks the browser command per platform', () => {
  assert.deepEqual(browserCommand('https://example.com/a', 'darwin'), {
    command: 'open',
    args: ['https://example.com/a']
  })
  assert.deepEqual(browserCommand('https://example.com/a', 'win32'), {
    command: 'rundll32',
    args: ['url.dll,FileProtocolHandler', 'https://example.com/a']
  })
  assert.deepEqual(browserCommand('https://example.com/a', 'linux'), {
    command: 'xdg-open',
    args: ['https://example.com/a']
  })
  const current = browserCommand('https://example.com/a')
  assert.equal(
    current.command,
    process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'rundll32' : 'xdg-open'
  )
  assert.throws(() => browserCommand('not a url', 'win32'), /invalid URL/)
  assert.throws(() => browserCommand('http://example.com/a', 'darwin'), /non-HTTPS URL/)
})

test('reports encrypted storage when auth.json is missing', async () => {
  await withCliHome({ 'traecli_auth.age': 'encrypted' }, () => {
    assert.equal(readAuth().kind, 'encrypted')
  })
})

test('resolves the CLI home and auth path from env and the home directory', async () => {
  const dir = tempDir('trae-usage-home-')
  try {
    await withEnv({ TRAECLI_HOME: dir, TRAE_HOME: join(dir, 't') }, () => {
      assert.equal(cliHome(), dir)
      assert.equal(authPath(), join(dir, 'auth.json'))
    })
    await withEnv({ TRAECLI_HOME: undefined, TRAE_HOME: join(dir, 't') }, () => {
      assert.equal(cliHome(), join(dir, 't', 'cli'))
      assert.equal(authPath(), join(dir, 't', 'cli', 'auth.json'))
    })
    await withEnv({ TRAECLI_HOME: undefined, TRAE_HOME: undefined, HOME: dir, USERPROFILE: dir }, () => {
      assert.equal(cliHome(), join(dir, '.trae', 'cli'))
      assert.equal(authPath(), join(dir, '.trae', 'cli', 'auth.json'))
    })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('finds traecli on PATH with per-OS executable names', async () => {
  const dir = tempDir('trae-usage-path-')
  const winBin = join(dir, 'traecli.cmd')
  const posixBin = join(dir, 'traecli')
  writeFileSync(winBin, '')
  writeFileSync(posixBin, '')
  const expected = realPlatform.value === 'win32' ? winBin : posixBin
  try {
    await withEnv({ TRAECLI_PATH: undefined, PATH: dir }, () => {
      assert.equal(findTraecli(), expected)
      setPlatform(realPlatform.value === 'win32' ? 'linux' : 'win32')
      try {
        assert.equal(findTraecli(), realPlatform.value === 'win32' ? posixBin : winBin)
      } finally {
        setPlatform(realPlatform.value)
      }
    })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('honors TRAECLI_PATH and falls back through configured and home directories', async () => {
  const dir = tempDir('trae-usage-find-')
  const bin = writeFakeCli(dir)
  const emptyHome = join(dir, 'empty-home')
  mkdirSync(emptyHome)
  const localHome = join(dir, 'local-home')
  mkdirSync(join(localHome, '.local', 'bin'), { recursive: true })
  writeFileSync(join(localHome, '.local', 'bin', 'traecli.exe'), '')
  const appData = join(dir, 'appdata')
  mkdirSync(join(appData, 'npm'), { recursive: true })
  writeFileSync(join(appData, 'npm', 'traecli.cmd'), '')
  writeFileSync(join(appData, 'npm', 'traecli.exe'), '')
  try {
    await withEnv({ TRAECLI_PATH: `  ${bin}  ` }, () => {
      assert.equal(findTraecli(), bin)
    })
    await withEnv(
      { TRAECLI_PATH: join(dir, 'missing'), PATH: '', HOME: emptyHome, USERPROFILE: emptyHome, APPDATA: undefined },
      () => {
        assert.equal(findTraecli(), null)
      }
    )
    await withEnv(
      { TRAECLI_PATH: undefined, PATH: undefined, HOME: emptyHome, USERPROFILE: emptyHome, APPDATA: undefined },
      () => {
        assert.equal(findTraecli(), null)
      }
    )
    await withEnv(
      { TRAECLI_PATH: undefined, PATH: ':', HOME: emptyHome, USERPROFILE: emptyHome, APPDATA: undefined },
      () => {
        assert.equal(findTraecli(), null)
      }
    )
    await withEnv(
      { TRAECLI_PATH: undefined, PATH: '', HOME: localHome, USERPROFILE: localHome, APPDATA: undefined },
      () => {
        setPlatform('win32')
        const localBin = join(localHome, '.local', 'bin', 'traecli.exe')
        assert.equal(findTraecli(), localBin)
      }
    )
    setPlatform(realPlatform.value)
    await withEnv(
      { TRAECLI_PATH: undefined, PATH: '', HOME: emptyHome, USERPROFILE: emptyHome, APPDATA: appData },
      () => {
        setPlatform('win32')
        assert.equal(findTraecli(), join(appData, 'npm', 'traecli.exe'))
      }
    )
    await withEnv(
      { TRAECLI_PATH: undefined, PATH: '', HOME: emptyHome, USERPROFILE: emptyHome, APPDATA: join(dir, 'empty-appdata') },
      () => {
        setPlatform('win32')
        assert.equal(findTraecli(), null)
      }
    )
  } finally {
    setPlatform(realPlatform.value)
    rmSync(dir, { recursive: true, force: true })
  }
})

test('uses TRAECLI_PATH override and reports missing-cli when no CLI exists', async () => {
  await withCliHome({}, (home) => {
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

test('refuses to start login without a CLI and reports login state', async () => {
  const dir = tempDir('trae-usage-no-cli-')
  const logs: string[] = []
  try {
    await withEnv({ TRAECLI_PATH: undefined, PATH: '', HOME: dir, USERPROFILE: dir, APPDATA: undefined }, async () => {
      await assert.rejects(() => startEnterpriseLogin((message) => logs.push(message)), /Trae CLI is not installed/)
      assert.equal(loginRunning(), false)
      assert.equal(loginNeedsCode(), false)
      assert.throws(() => submitLoginCode('code'), /not waiting for a code/)
      stopLogin()
      assert.equal(loginRunning(), false)
    })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('starts enterprise login, ignores normal links and logs exit', async () => {
  if (realPlatform.value === 'win32') {
    // Windows opens browsers via rundll32; browserCommand covers every OS above.
    return
  }
  const tools = tempDir('trae-usage-tools-')
  const outFile = join(tools, 'opened.jsonl')
  try {
    for (const name of ['open', 'xdg-open', 'cmd']) toolBin(tools, name, outFile)
    const chunks = [
      { after: 0, text: 'hello from cli\n' },
      { after: 100, text: 'visit https://login.example.com/other\n' }
    ]
    await withFakeLogin({ chunks, argsFile: join(tools, 'args.jsonl'), stayMs: 600, exitCode: 0 }, async () => {
      await withEnv({ PATH: tools }, async () => {
        const logs: string[] = []
        await startEnterpriseLogin((message) => logs.push(message))
        assert.equal(loginRunning(), true)
        await startEnterpriseLogin((message) => logs.push(message))
        await waitFor(() => {
          try {
            return readFileSync(join(tools, 'args.jsonl'), 'utf8').trim().length > 0
          } catch {
            return false
          }
        })
        await sleep(200)
        assert.equal(loginNeedsCode(), false)
        assert.equal(readFileSync(join(tools, 'args.jsonl'), 'utf8').trim(), JSON.stringify(['login', '--enterprise']))
        await waitFor(() => !loginRunning(), 3000)
        await waitFor(() => logs.some((line) => line.includes('exited code=0')), 3000)
        assert.ok(logs.includes('enterprise login started'))
        assert.ok(logs.some((line) => line.startsWith('enterprise login exited')))
        let opened = ''
        try {
          opened = readFileSync(outFile, 'utf8')
        } catch {
          opened = ''
        }
        assert.equal(opened, '')
      })
    })
  } finally {
    stopLogin()
    rmSync(tools, { recursive: true, force: true })
  }
})

test('ignores a printed link that is not a valid URL', async () => {
  const tools = tempDir('trae-usage-bad-url-')
  const outFile = join(tools, 'opened.jsonl')
  try {
    for (const name of ['open', 'xdg-open']) toolBin(tools, name, outFile)
    const chunks = [{ after: 100, text: 'Could not open a browser. https://[bad\n', stderr: true }]
    const env = realPlatform.value === 'win32' ? {} : { PATH: tools }
    await withFakeLogin({ chunks, stayMs: 600, exitCode: 0 }, async () => {
      await withEnv(env, async () => {
        const logs: string[] = []
        await startEnterpriseLogin((message) => logs.push(message))
        await waitFor(() => logs.some((line) => line.includes('exited code=0')), 3000)
        await sleep(200)
        let opened = ''
        try {
          opened = readFileSync(outFile, 'utf8')
        } catch {
          opened = ''
        }
        assert.equal(opened, '')
      })
    })
  } finally {
    stopLogin()
    rmSync(tools, { recursive: true, force: true })
  }
})

test('opens the printed link and stops login through POSIX branches on Windows', async () => {
  if (realPlatform.value !== 'win32') return
  const url = 'https://login.example.com/auth'
  const chunks = [{ after: 300, text: `Could not open a browser. ${url}\n`, stderr: true }]
  const originalSpawn = cp.spawn
  const browser = new EventEmitter() as EventEmitter & { unref: () => void }
  browser.unref = () => {}
  await withFakeLogin({ chunks, stayMs: 2000 }, async () => {
    const logs: string[] = []
    await startEnterpriseLogin((message) => logs.push(message))
    setPlatform('darwin')
    ;(cp as unknown as { spawn: unknown }).spawn = (...args: unknown[]) => {
      if (args[0] === 'open') return browser
      return (originalSpawn as (...a: unknown[]) => unknown)(...args)
    }
    syncBuiltinESMExports()
    try {
      await sleep(700)
      browser.emit('error', new Error('open missing'))
      assert.equal(loginRunning(), true)
      stopLogin()
      await sleep(100)
      assert.equal(loginRunning(), false)
    } finally {
      ;(cp as unknown as { spawn: unknown }).spawn = originalSpawn
      syncBuiltinESMExports()
      setPlatform(realPlatform.value)
    }
  })
})

test('opens the printed link once when the CLI could not open a browser', async () => {
  if (realPlatform.value === 'win32') return
  const tools = tempDir('trae-usage-tools-')
  const outFile = join(tools, 'opened.jsonl')
  const url = 'https://login.example.com/auth?state=1'
  try {
    for (const name of ['open', 'xdg-open', 'cmd']) toolBin(tools, name, outFile)
    const chunks = [
      { after: 0, text: `Could not open a browser. ${url}\n`, stderr: true },
      { after: 300, text: `Again could not open a browser. ${url}\n` }
    ]
    await withFakeLogin({ chunks, stayMs: 800 }, async () => {
      await withEnv({ PATH: tools }, async () => {
        await startEnterpriseLogin(() => {})
        await waitFor(() => {
          try {
            return readFileSync(outFile, 'utf8').trim().length > 0
          } catch {
            return false
          }
        })
        await sleep(400)
        const opened = readFileSync(outFile, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
        const expectedName = realPlatform.value === 'darwin' ? 'open' : 'xdg-open'
        assert.deepEqual(opened, [[expectedName, url]])
      })
    })
  } finally {
    stopLogin()
    rmSync(tools, { recursive: true, force: true })
  }
})

test('does not crash when the browser command cannot start', async () => {
  if (realPlatform.value === 'win32') return
  const empty = tempDir('trae-usage-empty-path-')
  const url = 'https://login.example.com/auth'
  try {
    await withFakeLogin({ stdout: `Could not open a browser. ${url}\n`, stayMs: 2000 }, async () => {
      await withEnv({ PATH: empty }, async () => {
        const logs: string[] = []
        await startEnterpriseLogin((message) => logs.push(message))
        await sleep(800)
        stopLogin()
        await sleep(100)
        assert.equal(loginRunning(), false)
        assert.ok(logs.includes('enterprise login started'))
      })
    })
  } finally {
    rmSync(empty, { recursive: true, force: true })
  }
})

test('receives a pasted enterprise login code', async () => {
  const dir = tempDir('trae-usage-code-')
  const codeFile = join(dir, 'code.txt')
  try {
    await withFakeLogin(
      { stdout: 'If the screen shows a code, paste it below\n', writeCodeFile: codeFile },
      async () => {
        const logs: string[] = []
        await startEnterpriseLogin((message) => logs.push(message))
        await waitFor(() => loginNeedsCode())
        assert.equal(loginNeedsCode(), true)
        submitLoginCode('  abc123  ')
        await waitFor(() => {
          try {
            return readFileSync(codeFile, 'utf8').includes('abc123')
          } catch {
            return false
          }
        })
        assert.equal(readFileSync(codeFile, 'utf8'), 'abc123\n')
        stopLogin()
        await sleep(100)
        assert.equal(loginRunning(), false)
      }
    )
  } finally {
    stopLogin()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('spawns a Windows .cmd login through the shell', async () => {
  const dir = tempDir('trae-usage-cmd-')
  try {
    const bin = realPlatform.value === 'win32' ? nodeBin(dir, 'traecli', RUNNER) : posixCmdBin(dir, 'traecli', RUNNER)
    const state = join(dir, 'state.json')
    writeFileSync(state, JSON.stringify({ stdout: 'started\n', exitNow: true, exitCode: 0 }))
    let cmdShim: string | undefined
    if (realPlatform.value !== 'win32') {
      const tools = join(dir, 'tools')
      mkdirSync(tools)
      cmdShim = join(tools, 'cmd.exe')
      writeFileSync(
        cmdShim,
        `#!/bin/sh
last=""
for a in "$@"; do last="$a"; done
last="\${last#\\"}"
last="\${last%\\"}"
exec /bin/sh -c "$last"
`
      )
      chmodSync(cmdShim, 0o755)
    }
    await withEnv(
      { TRAECLI_HOME: dir, TRAECLI_PATH: bin, FAKE_TRAECLI_STATE: state, PATH: cmdShim ? join(dir, 'tools') : process.env.PATH },
      async () => {
        if (realPlatform.value !== 'win32') setPlatform('win32')
        const logs: string[] = []
        await startEnterpriseLogin((message) => logs.push(message))
        await waitFor(() => logs.some((line) => line.includes('exited code=0')))
        assert.ok(logs.includes('enterprise login started'))
      }
    )
  } finally {
    setPlatform(realPlatform.value)
    stopLogin()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('waits for a ready login and stops the CLI process', async () => {
  await withFakeLogin({ stayMs: 5000 }, async ({ home }) => {
    const logs: string[] = []
    await startEnterpriseLogin((message) => logs.push(message))
    await sleep(100)
    writeFileSync(
      join(home, 'auth.json'),
      authFile({
        access_token: 'token',
        user_id: '9',
        login_method: 'trae_tob_browser',
        expires_at: '2099-01-01T00:00:00.000Z'
      })
    )
    const auth = await waitForEnterpriseLogin((message) => logs.push(message), 5000)
    assert.equal(auth.kind, 'ready')
    assert.equal(loginRunning(), false)
  })
})

test('keeps a re-authorize running until auth.json is rewritten over a still-valid old login', async () => {
  const enterprise = authFile({
    access_token: 'token',
    user_id: '9',
    login_method: 'trae_tob_browser',
    expires_at: '2099-01-01T00:00:00.000Z'
  })
  await withFakeLogin({ stayMs: 5000 }, async ({ home }) => {
    writeFileSync(join(home, 'auth.json'), enterprise)
    await startEnterpriseLogin(() => {})
    const waiting = waitForEnterpriseLogin(() => {}, 5000)
    await sleep(900)
    assert.equal(loginRunning(), true)
    writeFileSync(join(home, 'auth.json'), enterprise)
    assert.equal((await waiting).kind, 'ready')
    assert.equal(loginRunning(), false)
  })
})

test('stops a Windows login with a process-tree kill', async () => {
  const calls: unknown[][] = []
  const originalSpawn = cp.spawn
  const taskkill = new EventEmitter()
  await withFakeLogin({ stayMs: 800 }, async () => {
    await startEnterpriseLogin(() => {})
    try {
      setPlatform('win32')
      ;(cp as unknown as { spawn: unknown }).spawn = (...args: unknown[]) => {
        calls.push(args.slice(0, 2))
        return taskkill
      }
      syncBuiltinESMExports()
      stopLogin()
      taskkill.emit('error', new Error('taskkill missing'))
    } finally {
      setPlatform(realPlatform.value)
      ;(cp as unknown as { spawn: unknown }).spawn = originalSpawn
      syncBuiltinESMExports()
    }
    assert.equal(calls.length, 1)
    assert.equal(calls[0]![0], 'taskkill')
    assert.deepEqual((calls[0]![1] as string[]).filter((arg) => arg.startsWith('/')), ['/pid', '/T', '/F'])
    assert.equal(loginRunning(), false)
    await sleep(900)
  })
})

test('reports when login ends without a ready credential and redacts output', async () => {
  const secret = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'
  await withFakeLogin(
    { stdout: `Open https://login.example.com/auth?token=${secret}\nsecret ${secret}\n`, exitNow: true, exitCode: 2 },
    async () => {
      const logs: string[] = []
      await startEnterpriseLogin((message) => logs.push(message))
      await waitFor(() => !loginRunning())
      const realNow = Date.now
      let tick = realNow()
      Date.now = () => (tick += 600)
      try {
        const auth = await waitForEnterpriseLogin((message) => logs.push(message), 5000)
        assert.equal(auth.kind, 'logged-out')
      } finally {
        Date.now = realNow
      }
      const ended = logs.find((line) => line.startsWith('enterprise login ended:'))
      assert.ok(ended)
      assert.ok(ended!.includes('<url>'))
      assert.ok(ended!.includes('<redacted>'))
      assert.equal(ended!.includes(secret), false)
      assert.ok(logs.some((line) => line.includes('exited code=2')))
    }
  )
})

test('times out a login that never completes', async () => {
  await withFakeLogin({ stayMs: 5000 }, async () => {
    const logs: string[] = []
    await startEnterpriseLogin((message) => logs.push(message))
    await sleep(50)
    await assert.rejects(() => waitForEnterpriseLogin((message) => logs.push(message), 10), /timed out/)
    assert.equal(loginRunning(), false)
  })
})

test('logs when a running login is stopped', async () => {
  await withFakeLogin({ stayMs: 5000 }, async () => {
    const logs: string[] = []
    await startEnterpriseLogin((message) => logs.push(message))
    await sleep(50)
    stopLogin()
    await waitFor(() => logs.some((line) => line.includes('exited code=')), 2000)
    if (realPlatform.value !== 'win32') assert.ok(logs.some((line) => line.includes('exited code=null')))
  })
})
