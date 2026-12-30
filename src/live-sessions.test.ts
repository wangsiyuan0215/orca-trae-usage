import cp from 'node:child_process'
import fs from 'node:fs'
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, test } from 'orca/testing'
import {
  createLiveSessionDiscoverer,
  extractSessionFromOpenFile,
  isOrcaManagedTerminalProcess,
  parseLinuxProcEnv,
  parseLsofFilesByPid,
  parseOrcaEnvFromPsOutput,
  parseProcessTable
} from './live-sessions'

type ExecCallback = (error: Error | null, stdout: string, stderr: string) => void
type ExecHandler = (file: string, args: string[]) => { error?: Error | null; stdout?: string }

async function withExecFile(handler: ExecHandler, fn: () => Promise<void>): Promise<void> {
  const original = cp.execFile
  ;(cp as unknown as { execFile: unknown }).execFile = (
    file: string,
    args: string[],
    _options: unknown,
    callback: ExecCallback
  ) => {
    const result = handler(file, args)
    callback(result.error ?? null, result.stdout ?? '', '')
  }
  syncBuiltinESMExports()
  try {
    await fn()
  } finally {
    ;(cp as unknown as { execFile: unknown }).execFile = original
    syncBuiltinESMExports()
  }
}

async function withFsPatch(
  patch: Partial<Record<'existsSync' | 'readdirSync' | 'readlinkSync' | 'readFileSync', (...args: never[]) => unknown>>,
  fn: () => Promise<void>
): Promise<void> {
  const originals = new Map<string, unknown>()
  for (const [key, value] of Object.entries(patch)) {
    originals.set(key, (fs as unknown as Record<string, unknown>)[key])
    ;(fs as unknown as Record<string, unknown>)[key] = value
  }
  syncBuiltinESMExports()
  try {
    await fn()
  } finally {
    for (const [key, value] of originals) {
      ;(fs as unknown as Record<string, unknown>)[key] = value
    }
    syncBuiltinESMExports()
  }
}

function writeFileWithMtime(dir: string, name: string, mtimeMs: number): string {
  const path = join(dir, name)
  writeFileSync(path, '')
  utimesSync(path, new Date(mtimeMs), new Date(mtimeMs))
  return path
}

test('extracts Trae session ids from open session files', () => {
  assert.equal(extractSessionFromOpenFile('trae', ''), null)
  assert.equal(extractSessionFromOpenFile('codex', '/x/.trae/cli/sessions/rollout-1.jsonl'), null)
  assert.equal(extractSessionFromOpenFile('trae', '/x/.trae/cli/logs.jsonl'), null)
  assert.equal(extractSessionFromOpenFile('trae', '/x/.trae/cli/sessions/rollout.jsonl'), null)
  assert.deepEqual(
    extractSessionFromOpenFile('trae', '/x/.trae/cli/sessions/rollout-2026-01-01-11111111-2222-3333-4444-555555555555.jsonl'),
    { sessionId: '11111111-2222-3333-4444-555555555555', source: 'lsof:trae-rollout' }
  )
  assert.equal(
    extractSessionFromOpenFile('trae', 'C:\\Users\\me\\.trae\\cli\\sessions\\rollout-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee.jsonl')
      ?.sessionId,
    'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'
  )
  assert.equal(
    extractSessionFromOpenFile('trae', '/x/.trae/cli/sessions/rollout-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee.jsonl.lock'),
    null
  )
})

test('parses Orca environment variables from ps output', () => {
  const parsed = parseOrcaEnvFromPsOutput(
    [
      '',
      'not a process line',
      '100 ORCA_TERMINAL_HANDLE=term_100 ORCA_PANE_KEY=pane_100 ORCA_TAB_ID=tab_100 ORCA_WORKTREE_ID=/work/a',
      "101 ORCA_TERMINAL_HANDLE='term_101' ORCA_AGENT_PANE=\"pane_101\" ORCA_TAB_ID='' ORCA_WORKTREE_ID='/work/with spaces'",
      '102 ORCA_TERMINAL_HANDLE=not_term ORCA_TAB_ID=tab_102 ORCA_WORKTREE_ID=/work/with spaces ORCA_PANE_KEY=pane_102',
      '103 ORCA_TERMINAL_HANDLE=term_103 ORCA_TAB_ID=tab_103 ORCA_WORKTREE_ID=/work/with spaces',
      '104 ORCA_TAB_ID=\'abc',
      '105 ORCA_WORKTREE_ID=only-worktree',
      '106 ORCA_TERMINAL_HANDLE="" ORCA_PANE_KEY="" ORCA_TAB_ID=""',
      '107 ORCA_TERMINAL_HANDLE=term_107 ORCA_TAB_ID=tab_107 ORCA_WORKTREE_ID="/work/double spaces"',
      "108 ORCA_TAB_ID=tab_108 ORCA_WORKTREE_ID= ''",
      '109 ORCA_TERMINAL_HANDLE=term_109 ORCA_WORKTREE_ID= ""',
      "110 ORCA_TAB_ID='"
    ].join('\r\n')
  )
  assert.deepEqual(parsed.get(100), {
    terminalHandle: 'term_100',
    paneKey: 'pane_100',
    tabId: 'tab_100',
    worktreeId: '/work/a'
  })
  assert.deepEqual(parsed.get(101), {
    terminalHandle: 'term_101',
    paneKey: 'pane_101',
    tabId: null,
    worktreeId: '/work/with spaces'
  })
  assert.deepEqual(parsed.get(102), {
    terminalHandle: null,
    paneKey: 'pane_102',
    tabId: 'tab_102',
    worktreeId: '/work/with spaces'
  })
  assert.deepEqual(parsed.get(103), {
    terminalHandle: 'term_103',
    paneKey: null,
    tabId: 'tab_103',
    worktreeId: '/work/with spaces'
  })
  assert.deepEqual(parsed.get(104), {
    terminalHandle: null,
    paneKey: null,
    tabId: 'abc',
    worktreeId: null
  })
  assert.equal(parsed.has(105), false)
  assert.equal(parsed.has(106), false)
  assert.deepEqual(parsed.get(107), {
    terminalHandle: 'term_107',
    paneKey: null,
    tabId: 'tab_107',
    worktreeId: '/work/double spaces'
  })
  assert.deepEqual(parsed.get(108), {
    terminalHandle: null,
    paneKey: null,
    tabId: 'tab_108',
    worktreeId: null
  })
  assert.deepEqual(parsed.get(109), {
    terminalHandle: 'term_109',
    paneKey: null,
    tabId: null,
    worktreeId: null
  })
  assert.equal(parsed.has(110), false)
})

test('parses lsof output and process tables', () => {
  const files = parseLsofFilesByPid(
    ['', 'n/ignored', 'pabc', 'n/ignored-too', 'p100', 'n/file-a', 'f3', 'n/file-b', 'p100', 'n/file-c', 'p200'].join(
      '\n'
    )
  )
  assert.deepEqual(files.get(100), ['/file-a', '/file-b', '/file-c'])
  assert.deepEqual(files.get(200), [])

  const table = parseProcessTable(
    ['', 'bad line', '100 10 ttys001 traecli', '101 10 ?? /Applications/My App/orca-terminal-host', '102 1 ttys002 /bin/zsh'].join(
      '\r\n'
    )
  )
  assert.deepEqual(table.get(100), { pid: 100, ppid: 10, tty: 'ttys001', comm: 'traecli' })
  assert.deepEqual(table.get(101), {
    pid: 101,
    ppid: 10,
    tty: '??',
    comm: '/Applications/My App/orca-terminal-host'
  })
  assert.equal(table.size, 3)
})

test('recognizes Orca-managed terminal processes', () => {
  const table = parseProcessTable(
    [
      '100 10 ttys001 traecli',
      '10 1 ttys001 /usr/bin/orca-terminal-host',
      '200 1 ttys002 traecli',
      '300 301 ttys003 traecli',
      '301 300 ttys003 zsh',
      '400 999 ttys004 traecli',
      '500 10 ?? traecli'
    ].join('\n')
  )
  assert.equal(isOrcaManagedTerminalProcess(999, table), false)
  assert.equal(isOrcaManagedTerminalProcess(100, table), true)
  assert.equal(isOrcaManagedTerminalProcess(200, table), false)
  assert.equal(isOrcaManagedTerminalProcess(300, table), false)
  assert.equal(isOrcaManagedTerminalProcess(400, table), false)
  assert.equal(isOrcaManagedTerminalProcess(500, table), false)
})

test('parses Linux /proc environment variables', () => {
  assert.equal(parseLinuxProcEnv(''), null)
  assert.equal(parseLinuxProcEnv('=empty\0NOEQ\0PATH=/bin\0ORCA_PANE_KEY=\0ORCA_TAB_ID=\0ORCA_AGENT_PANE=\0'), null)
  assert.deepEqual(
    parseLinuxProcEnv(
      'PATH=/bin\0ORCA_TERMINAL_HANDLE=term_1\0ORCA_PANE_KEY=pane_1\0ORCA_TAB_ID=tab_1\0ORCA_WORKTREE_ID=wt_1\0'
    ),
    { terminalHandle: 'term_1', paneKey: 'pane_1', tabId: 'tab_1', worktreeId: 'wt_1' }
  )
  assert.deepEqual(
    parseLinuxProcEnv('ORCA_TERMINAL_HANDLE=bad\0ORCA_AGENT_PANE=agent_pane\0ORCA_TAB_ID=tab_2\0'),
    { terminalHandle: null, paneKey: 'agent_pane', tabId: 'tab_2', worktreeId: null }
  )
  assert.deepEqual(parseLinuxProcEnv('ORCA_TAB_ID=tab_3\0'), {
    terminalHandle: null,
    paneKey: null,
    tabId: 'tab_3',
    worktreeId: null
  })
  assert.equal(parseLinuxProcEnv('ORCA_WORKTREE_ID=wt\0'), null)
})

test('discovers live Trae sessions from Linux /proc files', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'trae-usage-live-'))
  try {
    const sessionDir = join(dir, '.trae', 'cli', 'sessions')
    mkdirSync(sessionDir, { recursive: true })
    const older = writeFileWithMtime(sessionDir, 'rollout-11111111-2222-3333-4444-555555555555.jsonl', 1000)
    const newer = writeFileWithMtime(sessionDir, 'rollout-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee.jsonl', 2000)
    const psOutput = [
      '10 1 ttys001 /usr/bin/orca-terminal-host',
      '100 10 ttys001 traecli',
      '101 10 ttys001 traecli',
      '102 10 ttys001 traecli',
      '200 10 ttys001 zsh'
    ].join('\n')
    const realExistsSync = fs.existsSync
    const realReaddirSync = fs.readdirSync
    const realReadlinkSync = fs.readlinkSync
    const realReadFileSync = fs.readFileSync
    await withExecFile(
      (file) => {
        if (file === 'ps') return { stdout: psOutput }
        return { error: new Error('unexpected command') }
      },
      async () => {
        await withFsPatch(
          {
            existsSync: ((path: string) =>
              path === '/proc' ? true : realExistsSync(path)) as unknown as (...args: never[]) => unknown,
            readFileSync: ((path: string, encoding: BufferEncoding) => {
              if (path === '/proc/100/environ') {
                return 'ORCA_TERMINAL_HANDLE=term_100\0ORCA_PANE_KEY=pane_100\0ORCA_TAB_ID=tab_100\0ORCA_WORKTREE_ID=wt_100\0'
              }
              if (path === '/proc/101/environ') return 'ORCA_TAB_ID=tab_101\0'
              if (path === '/proc/102/environ') return 'ORCA_TAB_ID=tab_102\0'
              return realReadFileSync(path, encoding)
            }) as unknown as (...args: never[]) => unknown,
            readdirSync: ((path: string) => {
              if (path === '/proc/100/fd') return ['1', '2', '3', '4', '5']
              if (path === '/proc/101/fd') throw new Error('gone')
              if (path === '/proc/102/fd') return ['3']
              return realReaddirSync(path)
            }) as unknown as (...args: never[]) => unknown,
            readlinkSync: ((path: string) => {
              if (path === '/proc/100/fd/1') return '/dev/null'
              if (path === '/proc/100/fd/2') throw new Error('gone')
              if (path === '/proc/100/fd/3') return older
              if (path === '/proc/100/fd/4') return newer
              if (path === '/proc/100/fd/5') return older
              if (path === '/proc/102/fd/3') return newer
              return realReadlinkSync(path)
            }) as unknown as (...args: never[]) => unknown
          },
          async () => {
            const discoverer = createLiveSessionDiscoverer({ platform: 'linux' })
            const bindings = await discoverer.discover()
            assert.deepEqual(bindings, [
              {
                pid: 102,
                agent: 'trae',
                sessionId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
                terminalHandle: null,
                paneKey: null,
                tabId: 'tab_102',
                worktreeId: null,
                source: 'lsof:trae-rollout'
              }
            ])
          }
        )
      }
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('falls back to ps env and lsof when /proc is unavailable', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'trae-usage-live-'))
  try {
    const sessionDir = join(dir, '.trae', 'cli', 'sessions')
    mkdirSync(sessionDir, { recursive: true })
    const sessionFile = writeFileWithMtime(sessionDir, 'rollout-11111111-2222-3333-4444-555555555555.jsonl', 1000)
    const psTable = ['10 1 ttys001 /usr/bin/orca-terminal-host', '100 10 ttys001 traecli', '102 10 ttys001 traecli'].join(
      '\n'
    )
    const calls: string[] = []
    const realReadFileSync = fs.readFileSync
    await withExecFile(
      (file, args) => {
        calls.push(`${file} ${args.join(' ')}`)
        if (file === 'ps' && args[0] === '-eo') return { stdout: psTable }
        if (file === 'ps' && args[0] === 'eww') {
          return { stdout: '100 ORCA_TERMINAL_HANDLE=term_100 ORCA_TAB_ID=tab_100\n' }
        }
        if (file === 'lsof') {
          return { error: new Error('lsof exit 1'), stdout: `p100\nn${sessionFile}\n` }
        }
        return { error: new Error('unexpected') }
      },
      async () => {
        await withFsPatch(
          {
            existsSync: (() => false) as unknown as (...args: never[]) => unknown,
            readFileSync: ((path: string, encoding: BufferEncoding) => {
              if (path.startsWith('/proc/')) throw new Error('no proc')
              return realReadFileSync(path, encoding)
            }) as unknown as (...args: never[]) => unknown
          },
          async () => {
            const discoverer = createLiveSessionDiscoverer({ platform: 'linux' })
            const bindings = await discoverer.discover()
            assert.equal(bindings.length, 1)
            assert.equal(bindings[0]?.sessionId, '11111111-2222-3333-4444-555555555555')
            assert.ok(calls.some((call) => call.startsWith('lsof ')))
          }
        )
      }
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('handles ps and lsof failures on macOS and Windows', async () => {
  const psTable = ['10 1 ttys001 /usr/bin/orca-terminal-host', '100 10 ttys001 traecli'].join('\n')

  await withExecFile(
    () => ({ error: new Error('no ps') }),
    async () => {
      const discoverer = createLiveSessionDiscoverer({ platform: 'darwin' })
      assert.deepEqual(await discoverer.discover(), [])
    }
  )

  await withExecFile(
    (file, args) => {
      if (file === 'ps' && args[0] === '-eo') return { stdout: psTable }
      if (file === 'ps' && args[0] === 'eww') return { error: new Error('eww failed') }
      return { error: new Error('unexpected') }
    },
    async () => {
      const discoverer = createLiveSessionDiscoverer({ platform: 'darwin' })
      assert.deepEqual(await discoverer.discover(), [])
    }
  )

  await withExecFile(
    (file, args) => {
      if (file === 'ps' && args[0] === '-eo') return { stdout: psTable }
      if (file === 'ps' && args[0] === 'eww') {
        return { stdout: '100 ORCA_TERMINAL_HANDLE=term_100 ORCA_TAB_ID=tab_100\n' }
      }
      if (file === 'lsof') return { error: new Error('lsof failed'), stdout: '' }
      return { error: new Error('unexpected') }
    },
    async () => {
      const discoverer = createLiveSessionDiscoverer({ platform: 'darwin' })
      assert.deepEqual(await discoverer.discover(), [])
    }
  )

  await withExecFile(
    (file, args) => {
      if (file === 'ps' && args[0] === '-eo') return { stdout: psTable }
      if (file === 'ps' && args[0] === 'eww') {
        return { stdout: '100 ORCA_TERMINAL_HANDLE=term_100 ORCA_TAB_ID=tab_100\n' }
      }
      if (file === 'lsof') return { stdout: 'p100\nn/dev/null\n' }
      return { error: new Error('unexpected') }
    },
    async () => {
      const discoverer = createLiveSessionDiscoverer({ platform: 'darwin' })
      assert.deepEqual(await discoverer.discover(), [])
    }
  )

  await withExecFile(
    (file, args) => {
      if (file === 'ps' && args[0] === '-eo') return { stdout: psTable }
      if (file === 'ps' && args[0] === 'eww') {
        return { stdout: '100 ORCA_TERMINAL_HANDLE=term_100 ORCA_TAB_ID=tab_100\n' }
      }
      if (file === 'lsof') {
        return {
          stdout:
            'p100\nn/missing/.trae/cli/sessions/rollout-11111111-2222-3333-4444-555555555555.jsonl\n'
        }
      }
      return { error: new Error('unexpected') }
    },
    async () => {
      const discoverer = createLiveSessionDiscoverer({ platform: 'darwin' })
      const bindings = await discoverer.discover()
      assert.equal(bindings.length, 1)
      assert.equal(bindings[0]?.sessionId, '11111111-2222-3333-4444-555555555555')
    }
  )

  await withExecFile(
    () => {
      throw new Error('should not run on Windows')
    },
    async () => {
      const discoverer = createLiveSessionDiscoverer({ platform: 'win32' })
      assert.deepEqual(await discoverer.discover(), [])
      assert.equal(typeof createLiveSessionDiscoverer().discover, 'function')
    }
  )
})

test('caches process environments and prefers the newest session file per terminal', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'trae-usage-live-'))
  try {
    const sessionDir = join(dir, '.trae', 'cli', 'sessions')
    mkdirSync(sessionDir, { recursive: true })
    const oldFile = writeFileWithMtime(sessionDir, 'rollout-11111111-2222-3333-4444-555555555555.jsonl', 1000)
    const newFile = writeFileWithMtime(sessionDir, 'rollout-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee.jsonl', 2000)
    const otherFile = writeFileWithMtime(sessionDir, 'rollout-99999999-8888-7777-6666-555555555555.jsonl', 3000)
    const psTable = [
      '10 1 ttys001 /usr/bin/orca-terminal-host',
      '100 10 ttys001 traecli',
      '101 10 ttys001 traecli',
      '102 10 ttys001 traecli',
      '103 10 ttys001 traecli'
    ].join('\n')
    const psTableRound1 = [
      '10 1 ttys001 /usr/bin/orca-terminal-host',
      '100 10 ttys001 traecli',
      '101 10 ttys001 traecli',
      '104 10 ttys001 traecli',
      '105 10 ttys001 traecli'
    ].join('\n')
    let ewwArgs: string[] = []
    let round = 1
    let psRound = psTableRound1
    await withExecFile(
      (file, args) => {
        if (file === 'ps' && args[0] === '-eo') return { stdout: psRound }
        if (file === 'ps' && args[0] === 'eww') {
          ewwArgs = args
          if (round === 1) {
            return {
              stdout: '100 ORCA_AGENT_PANE=shared_pane\n101 ORCA_TAB_ID=tab_101\n104 ORCA_TAB_ID=tab_104\n'
            }
          }
          return {
            stdout: '102 ORCA_AGENT_PANE=shared_pane\n103 ORCA_AGENT_PANE=shared_pane\n'
          }
        }
        if (file === 'lsof') {
          if (round === 1) {
            return { stdout: `p100\nn${newFile}\np101\nn/dev/null\np104\nn${oldFile}\nn${newFile}\n` }
          }
          return {
            stdout: `p100\nn${newFile}\np101\nn${otherFile}\np102\nn${otherFile}\np103\nn${oldFile}\n`
          }
        }
        return { error: new Error('unexpected') }
      },
      async () => {
        const discoverer = createLiveSessionDiscoverer({ platform: 'darwin' })
        const first = await discoverer.discover()
        assert.equal(first.length, 1)
        assert.equal(first[0]?.sessionId, 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee')
        assert.equal(first[0]?.terminalHandle, null)
        assert.equal(first[0]?.paneKey, 'shared_pane')
        assert.ok(ewwArgs.join(' ').includes('-p 100,101,104,105'))

        round = 2
        psRound = psTable
        const second = await discoverer.discover()
        assert.ok(ewwArgs.join(' ').includes('-p 102,103'))
        assert.equal(second.length, 2)
        const byPane = second.find((binding) => binding.paneKey === 'shared_pane')
        assert.equal(byPane?.pid, 102)
        assert.equal(byPane?.sessionId, '99999999-8888-7777-6666-555555555555')
        const byPid = second.find((binding) => binding.tabId === 'tab_101')
        assert.equal(byPid?.pid, 101)
        assert.equal(byPid?.sessionId, '99999999-8888-7777-6666-555555555555')

        round = 3
        psRound = '10 1 ttys001 /usr/bin/orca-terminal-host\n'
        assert.deepEqual(await discoverer.discover(), [])
      }
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
